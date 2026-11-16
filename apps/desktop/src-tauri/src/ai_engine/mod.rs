//! Service-level AI jobs (the engine core, E1). A job serves what a caller
//! asked for — today, translated captions on top of the player's caption
//! session — through stages that follow the playhead; the rules they share
//! live in `nova-engine`.
//!
//! One job per player, like the caption session it builds on: submitting a
//! new job cancels the previous one, and every job also ends with its caption
//! session (player closed, media or track switched).

pub mod title_job;
pub mod title_translation;
pub mod transcript_writer;
pub mod translation_stage;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::Serialize;

use crate::caption_session::CaptionCue;
use crate::model_runtime::RuntimeCancellation;

/// What a job sends its caller, in order, over the job's channel.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AiJobEvent {
    /// Every translated line kept around the playhead, in timeline order. It
    /// replaces the previous set.
    Translated {
        #[serde(rename = "targetLang")]
        target_lang: String,
        cues: Vec<CaptionCue>,
    },
    /// Translation hit an error; source captions remain available. A
    /// recoverable error is retried and the next `Translated` clears it;
    /// invalid input ends the job.
    Failed { note: String },
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
#[serde(rename_all = "camelCase")]
pub struct AiJobAccepted {
    pub job_id: String,
}

struct ActiveJob {
    id: String,
    cancel: RuntimeCancellation,
}

#[derive(Default)]
pub struct AiJobs {
    active: Mutex<Option<ActiveJob>>,
    next_id: AtomicU64,
}

impl AiJobs {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register a new job, cancelling the previous one. Returns its id and
    /// the cancellation its stages watch.
    pub fn replace(&self) -> (String, RuntimeCancellation) {
        let id = format!("job-{}", self.next_id.fetch_add(1, Ordering::Relaxed) + 1);
        let cancel = RuntimeCancellation::default();
        let previous = self.lock().replace(ActiveJob {
            id: id.clone(),
            cancel: cancel.clone(),
        });
        if let Some(previous) = previous {
            previous.cancel.cancel();
        }
        (id, cancel)
    }

    /// Cancel job `id`, if it is still the active one (a late cancel from a
    /// replaced caller must not stop its successor).
    pub fn cancel(&self, id: &str) {
        let mut active = self.lock();
        if active.as_ref().is_some_and(|job| job.id == id) {
            if let Some(job) = active.take() {
                job.cancel.cancel();
            }
        }
    }

    /// Cancel whatever runs (player closed, app quitting).
    pub fn stop(&self) {
        if let Some(job) = self.lock().take() {
            job.cancel.cancel();
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<ActiveJob>> {
        self.active.lock().unwrap_or_else(|p| p.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_job_cancels_the_previous_one_and_stale_cancels_are_ignored() {
        let jobs = AiJobs::new();
        let (first, first_cancel) = jobs.replace();
        let (second, second_cancel) = jobs.replace();
        assert_ne!(first, second);
        assert!(first_cancel.is_cancelled());
        // The first caller's cleanup arrives late: it must not stop the second.
        jobs.cancel(&first);
        assert!(!second_cancel.is_cancelled());
        jobs.cancel(&second);
        assert!(second_cancel.is_cancelled());
        let (_, third_cancel) = jobs.replace();
        jobs.stop();
        assert!(third_cancel.is_cancelled());
    }

    #[test]
    fn events_serialise_as_tagged_camel_case() {
        let event = AiJobEvent::Translated {
            target_lang: "fr".into(),
            cues: vec![],
        };
        assert_eq!(
            serde_json::to_string(&event).unwrap(),
            r#"{"kind":"translated","targetLang":"fr","cues":[]}"#
        );
        let failed = AiJobEvent::Failed { note: "x".into() };
        assert_eq!(
            serde_json::to_string(&failed).unwrap(),
            r#"{"kind":"failed","note":"x"}"#
        );
    }
}
