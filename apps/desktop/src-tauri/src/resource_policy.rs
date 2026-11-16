//! Deterministic, process-wide resource governor.
//!
//! Nova's priority order is fixed (master-plan §3.8):
//!
//! 1. Playback — represented by [`PlaybackActivityGuard`]s, never queued.
//! 2. Realtime transcription / translation — [`WorkClass::Realtime`].
//! 3. Interactive search / navigation — [`WorkClass::Interactive`].
//! 4. Explicit user import / refresh — [`WorkClass::Explicit`].
//! 5. Metadata enrichment — [`WorkClass::Metadata`].
//! 6. Background AI / indexing — [`WorkClass::Background`].
//! 7. Maintenance — [`WorkClass::Maintenance`].
//!
//! Bounded lanes share one policy:
//!
//! - One **model lane per compute unit** ([`ComputeUnit`]): native model
//!   initialization or inference on the CPU (ONNX Runtime) and on the
//!   accelerators (GPU and Neural Engine: whisper.cpp, MLX) is admitted
//!   separately, so a translation batch never waits for a speech window.
//! - The **job lane** bounds how many persisted desktop jobs run at once,
//!   across every profile and job kind. A job holds its [`JobSlot`] for its
//!   whole run and yields it at cooperative [`JobSlot::checkpoint`]s.
//!
//! Selection within a lane is deterministic: realtime first, then any waiter
//! that has been bypassed [`AGING_LIMIT`] times (bounded starvation), then
//! class rank, then the earliest deadline (a waiter without one is due when
//! it queued, so equal classes stay FIFO). While any playback guard is
//! alive, metadata, background and maintenance work is suspended; it resumes
//! when the last player session ends. Explicit import/refresh stays
//! admissible during playback because it never uses a model lane. OS memory
//! pressure ([`MemoryPressure`]) suspends more classes the worse it gets.
//! Already-running native calls finish their bounded unit — ONNX Runtime
//! cannot be preempted.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::{watch, Notify};

use crate::model_runtime::RuntimeCancellation;

/// A waiter bypassed this many times by lower-numbered-tier grants is served
/// before every class except realtime.
pub const AGING_LIMIT: u32 = 8;

/// A deadline counts as at most this far after the work queued, so work due
/// late is overtaken by same-class work for a bounded time only (ageing
/// within a class: after this, everything queued later ranks behind it).
pub const MAX_DEFER: Duration = Duration::from_secs(120);

/// The deadline a waiter is ordered by: its own, capped at [`MAX_DEFER`]
/// after `queued`, or `queued` when it has none.
fn effective_due(due: Option<Instant>, queued: Instant) -> Instant {
    let cap = queued + MAX_DEFER;
    due.map_or(queued, |due| due.min(cap))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WorkClass {
    Realtime,
    Interactive,
    Explicit,
    Metadata,
    Background,
    Maintenance,
}

impl WorkClass {
    /// Every admissible class, highest priority first.
    pub const ALL: [WorkClass; 6] = [
        Self::Realtime,
        Self::Interactive,
        Self::Explicit,
        Self::Metadata,
        Self::Background,
        Self::Maintenance,
    ];

    /// Master-plan priority tier. Tier 1 is playback, which is not a class.
    pub fn tier(self) -> u8 {
        match self {
            Self::Realtime => 2,
            Self::Interactive => 3,
            Self::Explicit => 4,
            Self::Metadata => 5,
            Self::Background => 6,
            Self::Maintenance => 7,
        }
    }

    fn rank(self) -> u8 {
        8 - self.tier()
    }

    pub fn allowed_during_playback(self) -> bool {
        matches!(self, Self::Realtime | Self::Interactive | Self::Explicit)
    }

    /// Whether the class is admitted while the OS reports `pressure`.
    pub fn allowed_under(self, pressure: MemoryPressure) -> bool {
        match pressure {
            MemoryPressure::Normal => true,
            MemoryPressure::Warn => !matches!(self, Self::Background | Self::Maintenance),
            MemoryPressure::Critical => {
                matches!(self, Self::Realtime | Self::Interactive | Self::Explicit)
            }
        }
    }

    /// Latency-sensitive work may exceed the resident-model budget when every
    /// resident model is leased, so a suspended low-priority lease holder can
    /// never block it (priority inversion).
    pub fn may_exceed_residency(self) -> bool {
        matches!(self, Self::Realtime | Self::Interactive)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Realtime => "realtime",
            Self::Interactive => "interactive",
            Self::Explicit => "explicit",
            Self::Metadata => "metadata",
            Self::Background => "background",
            Self::Maintenance => "maintenance",
        }
    }
}

/// The hardware a model runs on, which decides its model lane.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ComputeUnit {
    /// In-process ONNX Runtime on the CPU (translation, embeddings).
    Cpu,
    /// GPU and Neural Engine (whisper.cpp in the ASR worker; the TTS worker).
    /// One lane: whisper.cpp uses both units, and MLX competes with it for
    /// the same memory bandwidth.
    Accel,
}

impl ComputeUnit {
    pub const ALL: [ComputeUnit; 2] = [Self::Cpu, Self::Accel];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Cpu => "cpu",
            Self::Accel => "accel",
        }
    }
}

/// Why a job must wait at its next checkpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SlotWait {
    /// Something is playing and the job's class waits for playback.
    Playback,
    /// Memory is short.
    Memory,
    /// Every job slot is busy, or more urgent work wants this one.
    Busy,
}

/// The OS's memory pressure, as macOS reports it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum MemoryPressure {
    #[default]
    Normal,
    /// Memory is short: stop working ahead, drop idle models.
    Warn,
    /// The system is swapping hard: only what the user is waiting for runs.
    Critical,
}

impl MemoryPressure {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::Warn => "warn",
            Self::Critical => "critical",
        }
    }
}

const GB: u64 = 1_000_000_000;

/// Construction-time capacity policy. [`ResourceBudget::LOW_RESOURCE`] is the
/// deterministic constrained profile; OS memory pressure tightens either at
/// run time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResourceBudget {
    /// Concurrent native model calls on the CPU lane.
    pub cpu_operations: usize,
    /// Concurrent native model calls on the accelerator lane.
    pub accel_operations: usize,
    pub job_slots: usize,
    /// Bytes heavyweight model backends may keep resident (in this process
    /// or in a worker it owns), from each model's estimate.
    pub resident_bytes: u64,
}

impl ResourceBudget {
    /// The AI share of a 16 GB Mac (macOS, the webview and playback take
    /// 5–6 GB of the rest).
    pub const DEFAULT: Self = Self {
        cpu_operations: 1,
        accel_operations: 1,
        job_slots: 2,
        resident_bytes: 7 * GB,
    };
    pub const LOW_RESOURCE: Self = Self {
        cpu_operations: 1,
        accel_operations: 1,
        job_slots: 1,
        resident_bytes: 4 * GB,
    };

    fn capacity(self, lane: Lane) -> usize {
        match lane {
            Lane::Model(ComputeUnit::Cpu) => self.cpu_operations.max(1),
            Lane::Model(ComputeUnit::Accel) => self.accel_operations.max(1),
            Lane::Job => self.job_slots.max(1),
        }
    }
}

impl Default for ResourceBudget {
    fn default() -> Self {
        Self::DEFAULT
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Lane {
    Model(ComputeUnit),
    Job,
}

struct Waiter {
    ticket: u64,
    class: WorkClass,
    lane: Lane,
    bypassed: u32,
    /// When the result is needed; when it queued if the caller gave none.
    due: Instant,
}

struct State {
    budget: ResourceBudget,
    playback_sessions: usize,
    pressure: MemoryPressure,
    next_ticket: u64,
    waiters: Vec<Waiter>,
    active: Vec<(u64, Lane, WorkClass)>,
}

fn admissible(playback_sessions: usize, pressure: MemoryPressure, class: WorkClass) -> bool {
    (playback_sessions == 0 || class.allowed_during_playback()) && class.allowed_under(pressure)
}

impl State {
    fn eligible(&self, waiter: &Waiter) -> bool {
        admissible(self.playback_sessions, self.pressure, waiter.class)
    }

    fn active_in(&self, lane: Lane) -> usize {
        self.active.iter().filter(|(_, l, _)| *l == lane).count()
    }

    /// Deterministic choice of the next waiter for `lane`.
    fn select(&self, lane: Lane) -> Option<u64> {
        self.waiters
            .iter()
            .filter(|w| w.lane == lane && self.eligible(w))
            .max_by_key(|w| {
                (
                    w.class == WorkClass::Realtime,
                    w.bypassed >= AGING_LIMIT,
                    w.class.rank(),
                    std::cmp::Reverse(w.due),
                    std::cmp::Reverse(w.ticket),
                )
            })
            .map(|w| w.ticket)
    }

    fn grant(&mut self, ticket: u64, lane: Lane, class: WorkClass) {
        self.waiters.retain(|w| w.ticket != ticket);
        let (playback, pressure) = (self.playback_sessions, self.pressure);
        for w in &mut self.waiters {
            let eligible = admissible(playback, pressure, w.class);
            if w.lane == lane && eligible && w.class.rank() < class.rank() {
                w.bypassed = w.bypassed.saturating_add(1);
            }
        }
        self.active.push((ticket, lane, class));
    }
}

pub struct AdmissionController {
    state: Mutex<State>,
    changed: Notify,
    pressure: watch::Sender<MemoryPressure>,
}

impl Default for AdmissionController {
    fn default() -> Self {
        Self::new(ResourceBudget::DEFAULT)
    }
}

pub struct PlaybackActivityGuard {
    controller: Arc<AdmissionController>,
}

impl Drop for PlaybackActivityGuard {
    fn drop(&mut self) {
        let mut state = lock(&self.controller.state);
        state.playback_sessions = state.playback_sessions.saturating_sub(1);
        drop(state);
        self.controller.changed.notify_waiters();
    }
}

/// Holds one lane position; released on drop, including panic unwind.
pub struct AdmissionPermit {
    controller: Arc<AdmissionController>,
    ticket: u64,
}

impl Drop for AdmissionPermit {
    fn drop(&mut self) {
        let mut state = lock(&self.controller.state);
        state.active.retain(|(ticket, _, _)| *ticket != self.ticket);
        drop(state);
        self.controller.changed.notify_waiters();
    }
}

struct WaitingTicket {
    controller: Arc<AdmissionController>,
    ticket: u64,
    queued: bool,
}

impl Drop for WaitingTicket {
    fn drop(&mut self) {
        if !self.queued {
            return;
        }
        let mut state = lock(&self.controller.state);
        state.waiters.retain(|w| w.ticket != self.ticket);
        drop(state);
        self.controller.changed.notify_waiters();
    }
}

impl AdmissionController {
    pub fn new(budget: ResourceBudget) -> Self {
        Self {
            state: Mutex::new(State {
                budget,
                playback_sessions: 0,
                pressure: MemoryPressure::Normal,
                next_ticket: 0,
                waiters: Vec::new(),
                active: Vec::new(),
            }),
            changed: Notify::new(),
            pressure: watch::channel(MemoryPressure::Normal).0,
        }
    }

    /// Record the OS memory pressure. Waiting work the new level admits again
    /// is woken; subscribers (the model runtime, playhead stages) are told.
    pub fn set_memory_pressure(&self, pressure: MemoryPressure) {
        let changed = {
            let mut state = lock(&self.state);
            let changed = state.pressure != pressure;
            state.pressure = pressure;
            changed
        };
        if changed {
            self.pressure.send_replace(pressure);
            self.changed.notify_waiters();
        }
    }

    pub fn memory_pressure(&self) -> MemoryPressure {
        lock(&self.state).pressure
    }

    /// Follow the memory pressure (the current level is marked seen).
    pub fn subscribe_memory_pressure(&self) -> watch::Receiver<MemoryPressure> {
        self.pressure.subscribe()
    }

    pub fn budget(&self) -> ResourceBudget {
        lock(&self.state).budget
    }

    pub fn playback_started(self: &Arc<Self>) -> PlaybackActivityGuard {
        let mut state = lock(&self.state);
        state.playback_sessions = state.playback_sessions.saturating_add(1);
        drop(state);
        self.changed.notify_waiters();
        PlaybackActivityGuard {
            controller: Arc::clone(self),
        }
    }

    /// Admit one native model initialization or inference on `unit`'s lane.
    /// `due` is when its result is needed; earlier goes first within a class.
    pub async fn admit(
        self: &Arc<Self>,
        unit: ComputeUnit,
        class: WorkClass,
        due: Option<Instant>,
        cancellation: &RuntimeCancellation,
    ) -> Result<AdmissionPermit, ()> {
        self.acquire(Lane::Model(unit), class, due, cancellation)
            .await
    }

    /// Wait for one bounded job slot. Cancellation leaves no queued state.
    pub async fn acquire_job_slot(
        self: &Arc<Self>,
        class: WorkClass,
        cancellation: &RuntimeCancellation,
    ) -> Result<JobSlot, ()> {
        let permit = self.acquire(Lane::Job, class, None, cancellation).await?;
        Ok(JobSlot {
            controller: Arc::clone(self),
            class,
            permit: Some(permit),
            yields_to_peers: false,
        })
    }

    async fn acquire(
        self: &Arc<Self>,
        lane: Lane,
        class: WorkClass,
        due: Option<Instant>,
        cancellation: &RuntimeCancellation,
    ) -> Result<AdmissionPermit, ()> {
        let due = effective_due(due, Instant::now());
        let ticket = {
            let mut state = lock(&self.state);
            let ticket = state.next_ticket;
            state.next_ticket = state.next_ticket.wrapping_add(1);
            state.waiters.push(Waiter {
                ticket,
                class,
                lane,
                bypassed: 0,
                due,
            });
            ticket
        };
        let mut waiting = WaitingTicket {
            controller: Arc::clone(self),
            ticket,
            queued: true,
        };

        loop {
            // Register before examining the state so release notifications
            // between the state check and await cannot be lost.
            let notified = self.changed.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if cancellation.is_cancelled() {
                return Err(());
            }
            let granted = {
                let mut state = lock(&self.state);
                let free = state.active_in(lane) < state.budget.capacity(lane);
                if free && state.select(lane) == Some(ticket) {
                    state.grant(ticket, lane, class);
                    true
                } else {
                    false
                }
            };
            if granted {
                waiting.queued = false;
                // Capacity above one may admit the next waiter immediately.
                self.changed.notify_waiters();
                return Ok(AdmissionPermit {
                    controller: Arc::clone(self),
                    ticket,
                });
            }
            tokio::select! {
                _ = cancellation.cancelled() => return Err(()),
                _ = notified => {}
            }
        }
    }

    fn job_slot_must_yield(&self, class: WorkClass, yields_to_peers: bool) -> bool {
        self.job_slot_wait(class, yields_to_peers, true).is_some()
    }

    /// Why a job of `class` would wait for a slot now: one it `holding`s
    /// gives it up, one it lacks it cannot get. `None` when it would not.
    fn job_slot_wait(
        &self,
        class: WorkClass,
        yields_to_peers: bool,
        holding: bool,
    ) -> Option<SlotWait> {
        let state = lock(&self.state);
        if state.playback_sessions > 0 && !class.allowed_during_playback() {
            return Some(SlotWait::Playback);
        }
        if !class.allowed_under(state.pressure) {
            return Some(SlotWait::Memory);
        }
        let full = state.active_in(Lane::Job) >= state.budget.capacity(Lane::Job);
        if !holding {
            // Another eligible job waiter is chosen first.
            let queued = state
                .waiters
                .iter()
                .any(|w| w.lane == Lane::Job && state.eligible(w));
            return (full || queued).then_some(SlotWait::Busy);
        }
        let outranked = state.waiters.iter().any(|w| {
            w.lane == Lane::Job
                && state.eligible(w)
                && (w.class.rank() > class.rank()
                    || (yields_to_peers && w.class.rank() == class.rank()))
        });
        (full && outranked).then_some(SlotWait::Busy)
    }

    pub fn snapshot(&self) -> AdmissionSnapshot {
        let state = lock(&self.state);
        let model = |lane: &Lane| matches!(lane, Lane::Model(_));
        AdmissionSnapshot {
            playback_sessions: state.playback_sessions,
            queued_work: state.waiters.iter().filter(|w| model(&w.lane)).count(),
            active_work: state.active.iter().filter(|(_, l, _)| model(l)).count(),
            active_work_class: state
                .active
                .iter()
                .filter(|(_, lane, _)| model(lane))
                .map(|(_, _, class)| *class)
                .max_by_key(|class| class.rank()),
            queued_jobs: state.waiters.iter().filter(|w| w.lane == Lane::Job).count(),
            active_jobs: state.active_in(Lane::Job),
            suspended_work: state.waiters.iter().filter(|w| !state.eligible(w)).count(),
            memory_pressure: state.pressure,
            budget: state.budget,
        }
    }
}

/// A running job's bounded-concurrency position. Dropping it (completion,
/// failure, panic unwind) frees the slot.
pub struct JobSlot {
    controller: Arc<AdmissionController>,
    class: WorkClass,
    permit: Option<AdmissionPermit>,
    yields_to_peers: bool,
}

impl JobSlot {
    pub fn class(&self) -> WorkClass {
        self.class
    }

    /// Also give the slot up at checkpoints to waiting jobs of the *same*
    /// class. For jobs that run for an hour (a whole title): with one job
    /// slot, an import must not wait for a whole film to be transcribed.
    pub fn yielding_to_peers(mut self) -> Self {
        self.yields_to_peers = true;
        self
    }

    /// Give the slot back now (the job is about to wait on something else);
    /// the next [`checkpoint`](Self::checkpoint) takes one again.
    pub fn release(&mut self) {
        self.permit = None;
    }

    /// Whether the next [`checkpoint`](Self::checkpoint) will release the slot:
    /// playback suspends this class, or higher-priority work is waiting while
    /// every slot is busy.
    pub fn must_yield(&self) -> bool {
        self.permit.is_none()
            || self
                .controller
                .job_slot_must_yield(self.class, self.yields_to_peers)
    }

    /// Why the next [`checkpoint`](Self::checkpoint) would wait, if it would.
    pub fn wait_reason(&self) -> Option<SlotWait> {
        self.controller
            .job_slot_wait(self.class, self.yields_to_peers, self.permit.is_some())
    }

    /// [`checkpoint`](Self::checkpoint), telling `paused` when it has to wait
    /// (`Some(reason)`) and when it goes on (`None`). Nothing is said when it
    /// does not wait, or when it is cancelled while waiting.
    pub async fn checkpoint_reporting(
        &mut self,
        cancellation: &RuntimeCancellation,
        paused: &(dyn Fn(Option<SlotWait>) + Send + Sync),
    ) -> Result<(), ()> {
        let reason = if cancellation.is_cancelled() || !self.must_yield() {
            None
        } else {
            self.wait_reason()
        };
        if reason.is_some() {
            paused(reason);
        }
        let result = self.checkpoint(cancellation).await;
        if reason.is_some() && result.is_ok() {
            paused(None);
        }
        result
    }

    /// Cooperative preemption point. Call only between bounded units while no
    /// database transaction or exclusive resource is held. Returns `Err` once
    /// cancelled; the slot is then released.
    pub async fn checkpoint(&mut self, cancellation: &RuntimeCancellation) -> Result<(), ()> {
        if cancellation.is_cancelled() {
            self.permit = None;
            return Err(());
        }
        if !self.must_yield() {
            return Ok(());
        }
        self.permit = None;
        let permit = self
            .controller
            .acquire(Lane::Job, self.class, None, cancellation)
            .await?;
        self.permit = Some(permit);
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdmissionSnapshot {
    pub playback_sessions: usize,
    /// Model-lane waiters, every compute unit.
    pub queued_work: usize,
    /// Model calls running, every compute unit.
    pub active_work: usize,
    /// The most urgent class among the running model calls.
    pub active_work_class: Option<WorkClass>,
    pub queued_jobs: usize,
    pub active_jobs: usize,
    /// Waiters (any lane) held back by playback or memory pressure.
    pub suspended_work: usize,
    pub memory_pressure: MemoryPressure,
    pub budget: ResourceBudget,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests;
