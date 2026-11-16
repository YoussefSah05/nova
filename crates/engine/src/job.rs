//! Jobs: what a caller asked for, the stages that serve it, and the job's
//! lifecycle.

use serde::{Deserialize, Serialize};

/// A service a caller can request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(
    test,
    ts(
        export,
        rename = "AiService",
        export_to = "../../../apps/desktop/src/types/generated/"
    )
)]
pub enum Service {
    Transcribe,
    Translate,
}

/// A unit of work in a job, in dependency order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Transcribe,
    Translate,
}

impl Service {
    /// The stages this service needs, itself included.
    fn needs(self) -> &'static [Stage] {
        match self {
            Self::Transcribe => &[Stage::Transcribe],
            Self::Translate => &[Stage::Transcribe, Stage::Translate],
        }
    }
}

/// The stages that serve `services`, each once, in dependency order.
pub fn stages(services: &[Service]) -> Vec<Stage> {
    let mut out: Vec<Stage> = services
        .iter()
        .flat_map(|s| s.needs().iter().copied())
        .collect();
    out.sort();
    out.dedup();
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Queued,
    Running,
    /// Running, but nothing is due (every stage is at its horizon), a
    /// model is not ready yet, or the job waits for its resources (playback,
    /// memory, a busy job slot).
    Waiting,
    Done,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("a job cannot go from {from:?} to {to:?}")]
pub struct TransitionError {
    pub from: JobState,
    pub to: JobState,
}

impl JobState {
    pub fn is_final(self) -> bool {
        matches!(self, Self::Done | Self::Failed | Self::Cancelled)
    }

    /// The next state, if the move is allowed. Final states never change;
    /// any live job may fail or be cancelled.
    pub fn transition(self, to: JobState) -> Result<JobState, TransitionError> {
        use JobState::*;
        let allowed = match (self, to) {
            (from, _) if from.is_final() => false,
            (_, Failed | Cancelled) => true,
            (Queued, Running) => true,
            (Running, Waiting) | (Waiting, Running) => true,
            (Running | Waiting, Done) => true,
            _ => false,
        };
        if allowed {
            Ok(to)
        } else {
            Err(TransitionError { from: self, to })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::JobState::*;
    use super::*;

    #[test]
    fn translate_implies_transcribe_and_stages_are_unique_and_ordered() {
        assert_eq!(stages(&[Service::Transcribe]), vec![Stage::Transcribe]);
        assert_eq!(
            stages(&[Service::Translate]),
            vec![Stage::Transcribe, Stage::Translate]
        );
        assert_eq!(
            stages(&[Service::Translate, Service::Transcribe, Service::Translate]),
            vec![Stage::Transcribe, Stage::Translate]
        );
        assert!(stages(&[]).is_empty());
    }

    #[test]
    fn the_normal_lifecycle_is_allowed() {
        let s = Queued.transition(Running).unwrap();
        let s = s.transition(Waiting).unwrap();
        let s = s.transition(Running).unwrap();
        assert_eq!(s.transition(Done), Ok(Done));
    }

    #[test]
    fn live_jobs_can_fail_or_be_cancelled() {
        for from in [Queued, Running, Waiting] {
            assert_eq!(from.transition(Failed), Ok(Failed));
            assert_eq!(from.transition(Cancelled), Ok(Cancelled));
        }
    }

    #[test]
    fn final_states_never_change_and_shortcuts_are_rejected() {
        for from in [Done, Failed, Cancelled] {
            for to in [Queued, Running, Waiting, Done, Failed, Cancelled] {
                assert!(from.transition(to).is_err(), "{from:?} -> {to:?}");
            }
        }
        assert!(Queued.transition(Done).is_err());
        assert!(Queued.transition(Waiting).is_err());
        assert!(Running.transition(Queued).is_err());
    }

    #[test]
    fn services_serialise_in_lowercase() {
        assert_eq!(
            serde_json::to_string(&Service::Translate).unwrap(),
            "\"translate\""
        );
    }
}
