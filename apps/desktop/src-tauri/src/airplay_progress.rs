//! Watch progress while a title plays over AirPlay.
//!
//! The TV plays the stream itself, so the local player sits paused at the
//! hand-off position and the playback coordinator holds its writes (see
//! `SessionPolicy::set_remote`). This writes the TV's position instead:
//! every few seconds while the TV has the title, and once more when AirPlay
//! ends or moves to another title. A title the TV played to 95% counts as
//! finished, as it does in the local player.

use std::sync::Arc;
use std::time::Duration;

use nova_storage::WatchHistoryRepository;
use sqlx::SqlitePool;
use tauri::async_runtime::JoinHandle;

use crate::airplay::{AirPlayEngine, AirPlayStatus};
use crate::playback_coordinator::COMPLETED_THRESHOLD;

/// How often the TV's position is written while it plays.
const PROGRESS_INTERVAL: Duration = Duration::from_secs(10);

/// What to write for `status`: `(position, duration, completed)`, or `None`
/// when the TV doesn't have the title (yet) or its position isn't known.
pub fn progress_of(status: &AirPlayStatus) -> Option<(f64, Option<f64>, bool)> {
    if !status.engaged || !status.active || status.error.is_some() {
        return None;
    }
    let position = status.position_sec;
    if !position.is_finite() || position <= 0.0 {
        return None;
    }
    let duration = status.duration_sec.filter(|d| d.is_finite() && *d > 0.0);
    let completed = duration.is_some_and(|d| position / d >= COMPLETED_THRESHOLD);
    Some((position, duration, completed))
}

/// The title on AirPlay whose progress is being written.
pub struct AirPlayProgress {
    target: Arc<Target>,
    task: JoinHandle<()>,
}

struct Target {
    pool: Arc<SqlitePool>,
    media_kind: String,
    media_id: i64,
}

impl Target {
    async fn record(&self, (position, duration, completed): (f64, Option<f64>, bool)) {
        let written = WatchHistoryRepository::new(&self.pool)
            .record_progress(
                &self.media_kind,
                self.media_id,
                position,
                duration,
                completed,
                None,
            )
            .await;
        if let Err(e) = written {
            tracing::warn!(error = %e, "airplay progress not written");
        }
    }
}

impl AirPlayProgress {
    /// Start writing the TV's progress for this title.
    pub fn start(
        engine: Arc<AirPlayEngine>,
        pool: Arc<SqlitePool>,
        media_kind: String,
        media_id: i64,
    ) -> Self {
        let target = Arc::new(Target {
            pool,
            media_kind,
            media_id,
        });
        let writer = target.clone();
        let task = tauri::async_runtime::spawn(async move {
            let mut ticks = tokio::time::interval(PROGRESS_INTERVAL);
            ticks.tick().await;
            let mut last: Option<(f64, bool)> = None;
            loop {
                ticks.tick().await;
                let Some(progress) = progress_of(&engine.latest_status()) else {
                    continue;
                };
                let (position, _, completed) = progress;
                let moved =
                    last.is_none_or(|(at, done)| (position - at).abs() >= 1.0 || done != completed);
                if moved {
                    last = Some((position, completed));
                    writer.record(progress).await;
                }
            }
        });
        Self { target, task }
    }

    /// Stop writing, after one last write of where the TV is. Call it before
    /// AirPlay is cleared or moves to another title, while the engine's
    /// status is still this title's.
    pub async fn end(self, engine: &AirPlayEngine) {
        self.task.abort();
        if let Some(progress) = progress_of(&engine.latest_status()) {
            self.target.record(progress).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on_tv(position_sec: f64, duration_sec: Option<f64>) -> AirPlayStatus {
        AirPlayStatus {
            engaged: true,
            active: true,
            position_sec,
            duration_sec,
            ..Default::default()
        }
    }

    #[test]
    fn the_tvs_position_is_written_only_while_the_tv_has_the_title() {
        assert_eq!(
            progress_of(&on_tv(600.0, Some(5400.0))),
            Some((600.0, Some(5400.0), false))
        );
        // Not on the TV, not loaded, failed, or no position yet.
        let mut local = on_tv(600.0, Some(5400.0));
        local.engaged = false;
        assert_eq!(progress_of(&local), None);
        let mut cleared = on_tv(600.0, Some(5400.0));
        cleared.active = false;
        assert_eq!(progress_of(&cleared), None);
        let mut failed = on_tv(600.0, Some(5400.0));
        failed.error = Some("AirPlay couldn't play this title".into());
        assert_eq!(progress_of(&failed), None);
        assert_eq!(progress_of(&on_tv(0.0, Some(5400.0))), None);
        assert_eq!(progress_of(&on_tv(f64::NAN, Some(5400.0))), None);
    }

    #[test]
    fn a_title_played_to_95_percent_is_finished() {
        assert_eq!(
            progress_of(&on_tv(5130.0, Some(5400.0))),
            Some((5130.0, Some(5400.0), true))
        );
        assert_eq!(
            progress_of(&on_tv(5100.0, Some(5400.0))),
            Some((5100.0, Some(5400.0), false))
        );
        // Without a length it can't be called finished.
        assert_eq!(
            progress_of(&on_tv(5130.0, None)),
            Some((5130.0, None, false))
        );
    }
}
