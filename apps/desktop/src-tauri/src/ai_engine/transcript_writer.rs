//! One writer per transcript. A player's caption session and a whole-title
//! job both append lines to the transcript of a (profile, media, audio track);
//! two of them at once would store the same speech twice.
//!
//! The player always wins. It *pre-empts* a running title job (halts it) and
//! then holds the key for its whole life. A title job holds the key for one
//! run; when halted it returns, waits until no player wants the key, and runs
//! again from the stored coverage. Nothing in flight is lost: a halted run
//! stores at most the window it was finishing, before the player reads the
//! coverage.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tokio::sync::{Notify, OwnedMutexGuard};

use crate::model_runtime::RuntimeCancellation;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct WriterKey {
    pub profile_id: String,
    /// The stream's content key (or `kind:id` when it cannot be resolved).
    pub title: String,
    pub track: i64,
}

#[derive(Default)]
struct Slot {
    writer: Arc<tokio::sync::Mutex<()>>,
    state: Mutex<SlotState>,
    /// Signalled when the last player lets go.
    released: Notify,
}

#[derive(Default)]
struct SlotState {
    /// Players holding or waiting for the key.
    players: usize,
    /// Halts the title run holding the key.
    background: Option<RuntimeCancellation>,
}

#[derive(Default)]
pub struct TranscriptWriters {
    slots: Mutex<HashMap<WriterKey, Arc<Slot>>>,
}

/// A player's hold on a key; dropping it lets a waiting title job run.
/// Fields drop in order: the key is unlocked before waiters are told.
pub struct PlayerWriter {
    _writer: OwnedMutexGuard<()>,
    _claim: PlayerClaim,
}

/// A title run's hold on a key. `halt` is cancelled when a player pre-empts.
pub struct BackgroundWriter {
    slot: Arc<Slot>,
    _writer: OwnedMutexGuard<()>,
}

impl Drop for BackgroundWriter {
    fn drop(&mut self) {
        lock(&self.slot.state).background = None;
    }
}

/// Counts a player in from the moment it asks, so a title run that gets the
/// key between the player's request and its turn gives it back at once.
struct PlayerClaim(Arc<Slot>);

impl Drop for PlayerClaim {
    fn drop(&mut self) {
        let mut state = lock(&self.0.state);
        state.players -= 1;
        if state.players == 0 {
            self.0.released.notify_waiters();
        }
    }
}

impl TranscriptWriters {
    pub fn new() -> Self {
        Self::default()
    }

    fn slot(&self, key: &WriterKey) -> Arc<Slot> {
        let mut slots = lock(&self.slots);
        // Forget keys nobody holds, so the map stays as small as the work.
        slots.retain(|k, slot| k == key || Arc::strong_count(slot) > 1);
        Arc::clone(slots.entry(key.clone()).or_default())
    }

    /// Take `key` for a player, halting any title run that holds it. Waits
    /// only for that run to stop (it stores at most the window it was
    /// finishing) and for an earlier player of the same key.
    pub async fn player(&self, key: &WriterKey) -> PlayerWriter {
        let slot = self.slot(key);
        {
            let mut state = lock(&slot.state);
            state.players += 1;
            if let Some(halt) = state.background.take() {
                halt.cancel();
            }
        }
        // Counted from here, so a cancelled wait also lets go.
        let claim = PlayerClaim(Arc::clone(&slot));
        let writer = Arc::clone(&slot.writer).lock_owned().await;
        PlayerWriter {
            _writer: writer,
            _claim: claim,
        }
    }

    /// Take `key` for a title run once no player holds or wants it. `halt`
    /// is cancelled if a player arrives later. `None` when `stop` fires
    /// first.
    pub async fn background(
        &self,
        key: &WriterKey,
        halt: &RuntimeCancellation,
        stop: &RuntimeCancellation,
    ) -> Option<BackgroundWriter> {
        let slot = self.slot(key);
        loop {
            // Wait until no player holds or wants the key.
            loop {
                let released = slot.released.notified();
                tokio::pin!(released);
                released.as_mut().enable();
                if lock(&slot.state).players == 0 {
                    break;
                }
                tokio::select! {
                    _ = stop.cancelled() => return None,
                    _ = released => {}
                }
            }
            let writer = tokio::select! {
                _ = stop.cancelled() => return None,
                writer = Arc::clone(&slot.writer).lock_owned() => writer,
            };
            let mut state = lock(&slot.state);
            if state.players > 0 {
                // A player asked while this run waited: it goes first.
                drop(state);
                drop(writer);
                continue;
            }
            state.background = Some(halt.clone());
            drop(state);
            return Some(BackgroundWriter {
                slot: Arc::clone(&slot),
                _writer: writer,
            });
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|p| p.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn key(media_id: i64) -> WriterKey {
        WriterKey {
            profile_id: "p".into(),
            title: format!("title-{media_id}"),
            track: 0,
        }
    }

    const SHORT: Duration = Duration::from_millis(50);

    #[tokio::test]
    async fn a_player_halts_the_title_run_and_waits_for_it_to_let_go() {
        let writers = Arc::new(TranscriptWriters::new());
        let (halt, stop) = (
            RuntimeCancellation::default(),
            RuntimeCancellation::default(),
        );
        let run = writers.background(&key(1), &halt, &stop).await.unwrap();

        let player = tokio::spawn({
            let writers = Arc::clone(&writers);
            async move { writers.player(&key(1)).await }
        });
        tokio::time::timeout(SHORT, halt.cancelled())
            .await
            .expect("the player halts the run");
        // The player waits until the run has stored its last window.
        tokio::time::sleep(SHORT).await;
        assert!(!player.is_finished());
        drop(run);
        tokio::time::timeout(SHORT, player)
            .await
            .expect("the player gets the key once the run lets go")
            .unwrap();
    }

    #[tokio::test]
    async fn a_title_run_waits_while_a_player_holds_the_key_then_resumes() {
        let writers = Arc::new(TranscriptWriters::new());
        let player = writers.player(&key(1)).await;
        let (halt, stop) = (
            RuntimeCancellation::default(),
            RuntimeCancellation::default(),
        );
        let run = tokio::spawn({
            let writers = Arc::clone(&writers);
            let (halt, stop) = (halt.clone(), stop.clone());
            async move { writers.background(&key(1), &halt, &stop).await.is_some() }
        });
        tokio::time::sleep(SHORT).await;
        assert!(!run.is_finished(), "the run waits for the player");
        drop(player);
        assert!(tokio::time::timeout(SHORT, run).await.unwrap().unwrap());
        assert!(!halt.is_cancelled());
    }

    #[tokio::test]
    async fn a_waiting_title_run_can_be_stopped() {
        let writers = TranscriptWriters::new();
        let _player = writers.player(&key(1)).await;
        let (halt, stop) = (
            RuntimeCancellation::default(),
            RuntimeCancellation::default(),
        );
        stop.cancel();
        assert!(writers.background(&key(1), &halt, &stop).await.is_none());
    }

    #[tokio::test]
    async fn different_titles_do_not_block_each_other() {
        let writers = TranscriptWriters::new();
        let (halt, stop) = (
            RuntimeCancellation::default(),
            RuntimeCancellation::default(),
        );
        let _run = writers.background(&key(1), &halt, &stop).await.unwrap();
        let _player = tokio::time::timeout(SHORT, writers.player(&key(2)))
            .await
            .expect("another title's player is not blocked");
        assert!(!halt.is_cancelled());
    }

    #[tokio::test]
    async fn players_of_the_same_title_take_turns() {
        let writers = Arc::new(TranscriptWriters::new());
        let first = writers.player(&key(1)).await;
        let second = tokio::spawn({
            let writers = Arc::clone(&writers);
            async move {
                let _held = writers.player(&key(1)).await;
            }
        });
        tokio::time::sleep(SHORT).await;
        assert!(!second.is_finished());
        drop(first);
        tokio::time::timeout(SHORT, second).await.unwrap().unwrap();
        // Both let go: a title run gets the key straight away.
        let (halt, stop) = (
            RuntimeCancellation::default(),
            RuntimeCancellation::default(),
        );
        assert!(
            tokio::time::timeout(SHORT, writers.background(&key(1), &halt, &stop))
                .await
                .unwrap()
                .is_some()
        );
    }

    #[tokio::test]
    async fn unused_keys_are_forgotten() {
        let writers = TranscriptWriters::new();
        drop(writers.player(&key(1)).await);
        drop(writers.player(&key(2)).await);
        assert_eq!(lock(&writers.slots).len(), 1);
    }
}
