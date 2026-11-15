# E2: the AI scheduler (contract)

Date: 2026-11-16. Status: **implemented, in review.** Plan: [AI engine plan](ai-engine-plan-2026-11.md)
§3.4–3.5, §4 and §12. This builds on E1 ([e1-engine-core](e1-engine-core.md)).

E2 changes how AI work shares the machine. It extends `resource_policy.rs` and
`model_runtime.rs` and adds no second scheduler.

## What is wrong today

- **One model lane for everything.** `ResourceBudget.model_operations = 1` admits one model
  call at a time across the whole app. A whisper window decode (GPU and Neural Engine, in the
  ASR worker) and an Opus-MT batch (CPU, in process) wait for each other, although they use
  different hardware. Dubbing adds TTS on the GPU, which would queue behind both.
- **A model count, not bytes.** `resident_models: 2` treats a 20 MB VAD like a 6 GB TTS model.
  The E0 bench measured peaks of 5.5–21 GB for TTS models of 0.6–2 B parameters.
- **No memory-pressure signal** (M05 gap). The budget is fixed at construction, and the app
  never notices that macOS is swapping.
- **FIFO inside a class.** A translation batch for a line due in 80 s can run before one due in
  2 s.

## Scope

1. **Lanes per compute unit.**
   - The single model lane becomes two: `Cpu` (ONNX Runtime: Opus-MT, embeddings) and `Accel`
     (GPU and Neural Engine: whisper.cpp, and the TTS worker in E5).
   - They are one `Accel` lane, not two, because whisper.cpp uses both units and MLX's GPU work
     competes with it for memory bandwidth.
   - Each backend adapter declares its unit. A lease admits on its model's lane.
   - `ResourceBudget { cpu_operations: 1, accel_operations: 1, .. }`. A unit's capacity
     above one is left for measurement.
   - The job lane is unchanged.
2. **A byte budget.**
   - `resident_models` becomes `resident_bytes`: 7 GB by default, 4 GB in the low-resource
     profile.
   - A model reserves its manifest `est_resident_bytes`. A model with no estimate reserves
     `UNKNOWN_RESIDENT_BYTES` (512 MB).
   - A cold load evicts idle, unleased models, least recently used first, until it fits.
   - A model larger than the whole budget may still load once nothing else is resident.
     Otherwise it could never run.
   - Realtime and Interactive work may still exceed the budget when every resident model is
     leased (priority inversion rule, unchanged).
   - The snapshot reports bytes resident and the byte budget.
3. **Memory pressure.**
   - `MemoryPressure { Normal, Warn, Critical }` on the `AdmissionController`, published on a
     `watch` channel.
   - On macOS, a background task polls `kern.memorystatus_vm_pressure_level` once a second
     (1 normal, 2 warn, 4 critical). Other platforms stay `Normal`.
   - A GCD dispatch source would send events instead, but needs block FFI for no real gain at
     one-second resolution.
   - **Warn:**
     - idle, unleased resident models are evicted;
     - `Background` and `Maintenance` admissions wait, as they do during playback;
     - playhead stages shrink their lead to the minimum (translation: 30 s ahead instead
       of 90 s).
   - **Critical:**
     - everything idle is evicted;
     - only `Realtime`, `Interactive` and `Explicit` work is admitted;
     - Realtime and Interactive may no longer exceed the byte budget.
   - Returning to `Normal` resumes waiting work.
4. **Deadlines inside a class.**
   - A waiter may carry a deadline (`Instant`), the time its result is needed.
   - Within a class and lane, the earliest deadline goes first.
   - A waiter without a deadline counts as due when it was queued, so the old FIFO order is the
     special case and late requests cannot starve.
   - Class order, the realtime-first rule and `AGING_LIMIT` across classes are unchanged.
   - The translation stage passes `now + (first line start − playhead)`.
5. **Segment retry with backoff.**
   - E1's retry rule (0.5 s doubling to 30 s, reported once, reset on success) moves to
     `nova_engine::retry::Backoff`, a pure type with tests.
   - The translation stage uses it. Later stages (ASR windows, TTS lines) reuse it.

## Not in scope

- **B2, persisted job retries** (imports, EPG refresh; `m05-m16-governed-work.md`). It belongs
  to a different subsystem, the persisted `JobQueue`, and needs a migration. It stays its own
  slice.
- **Measured footprint after load.** The E5 ML worker reports its own footprint. Until then,
  estimates are trusted.
- **TTS work, dub degradation and the ML worker**, all E5. E2 only provides the `Accel` lane
  and the budget they will use.
- **Deadlines for ASR windows.** ASR now has its own lane, where it mostly runs alone. They can
  be added when TTS shares it.

## Validation (exit gate)

Scripted tests, no real models:

- **Policy:**
  - work on `Cpu` and `Accel` runs at the same time; two `Accel` calls run one after the
    other;
  - the earliest deadline goes first within a class, and a request with no deadline is not
    starved;
  - `AGING_LIMIT` still bounds starvation with deadlines present;
  - Warn and Critical hold back the right classes, and Normal resumes them.
- **Runtime, with fake adapters:**
  - a fake ASR (`Accel`), MT (`Cpu`) and TTS (`Accel`) model: MT runs alongside ASR, TTS waits
    for ASR;
  - the byte budget evicts least recently used until a load fits;
  - an oversized model loads alone;
  - Warn evicts idle models and never a leased one.
- **Stage:** under Warn, the translation stage stops at the reduced lead.
- `just lint && just typecheck && just test`, an independent review, then the status doc.

## As built

- **Lanes:** `ComputeUnit::{Cpu, Accel}`. Each `BackendAdapter` reports its unit:
  - whisper.cpp and the caption timing models (which run inside the ASR worker's decodes) are
    `Accel`;
  - Opus-MT and embeddings are `Cpu`.

  `AdmissionController::admit(unit, class, due, cancel)` replaces the single model lane. The
  snapshot adds `active_work`.
- **Bytes:** `Residency` counts models and bytes. `UNKNOWN_RESIDENT_BYTES` is 512 MB. Tests
  that meant "room for one model" use a budget of exactly that.
- **Pressure:**
  - `memory_pressure.rs` polls `kern.memorystatus_vm_pressure_level` with `sysctlbyname`.
    Unknown kernel values read as `Warn`, never as all clear.
  - `ModelRuntimeManager::apply_memory_pressure` sets the level and unloads every idle,
    unleased model at Warn or worse.
  - A load waiting for room also wakes when the level changes, so easing from Critical lets
    realtime work go over budget again without waiting for a lease to end.
- **Deadlines:**
  - `ModelLease::run_blocking_due`; `run_blocking_at` is the no-deadline case.
  - Translation takes a `TranslateContext` (runtime, root, pool, cancel, due), which keeps
    `translate_lines` and `translate_hop` under clippy's argument limit.
  - The stage passes `now + (first line start − playhead)`.
- **Pace:** `translation_stage::Pace { horizon, pressure }` uses `Horizon::constrained()`
  (`min_due_ahead`, 30 s for translation) whenever the level is not `Normal`.
- **Backoff:** `nova_engine::retry::Backoff`. The stage's retry rule is unchanged.
- A mutation check confirmed that the lane test fails when both fake models share the CPU lane.

### Review fixes

- **Realtime and interactive loads may exceed the budget again at Critical.** Forbidding it
  froze captions: the room they waited for was held by Background work that Critical itself
  suspends, mid-load or leased. That is the same priority inversion `may_exceed_residency`
  exists for. Idle models are still unloaded at Critical.
- **While pressure lasts, idle models are swept every 15 s,** not only when the level changes.
  This catches models leased when it began, or loaded since.
- **Deadlines are capped at `MAX_DEFER`,** 120 s after the work queues. Within a class, work
  due late is overtaken for a bounded time only.
