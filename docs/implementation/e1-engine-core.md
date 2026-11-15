# E1: engine core — implementation contract

Status: implemented, 2026-11-15. See **As built** at the end for where the implementation
differs from this contract. Part of the local AI engine plan
([ai-engine-plan-2026-11.md](ai-engine-plan-2026-11.md), §3 and §12). Branch:
`feat/engine-core`, off `main` once E0 is merged.

## Goal

Introduce the service-level job layer that E2–E5 build on, with **no change the user can see**:
- captions appear as fast as today;
- translated captions look and behave as today;
- caches written before E1 stay valid.

The one deliberate change is internal: **translation moves from frontend polling to a backend
stage** driven by the playhead. Today React polls `translate_caption_segments` every 300 ms.
Dubbing (E5) needs translations whether or not a caption overlay is on screen, so the backend
has to own the loop.

## Existing code to reuse

| Code | What E1 does with it |
|---|---|
| `caption_session.rs`: `merge_interval`, `next_gap`, `point_covered`, `covers_to`, `covered_total` and their tests | **Moved** to `nova-engine::coverage` unchanged. `caption_session` calls them from there |
| `commands/translation.rs` `cache_key` | Rebuilt on `nova-engine::artifact::ArtifactKey`. A golden test proves the resulting string is **byte-identical**, so existing `transcript_translations` rows still hit |
| `commands/translation.rs` `translate_hop`, `validate_output`, pivot routing, `TranslationRepository` | Reused by the new translation stage as is |
| `CaptionSessionManager` (start, prepare/adopt, `set_playhead`, `stop`, `translation_context`) | Stays the transcription stage. It gains one output: a bounded channel of committed segments, next to its existing `transcription:cues` event |
| `useTranslatedCaptions.ts` horizon rule: lines from 10 s behind to 90 s ahead of the playhead, batches of 8, backwards seek re-requests from the cache | Moves to the Rust stage with the same numbers |
| `ModelRuntimeManager` leases at `WorkClass::Realtime` | Unchanged |

## Missing behaviour (what E1 adds)

1. **`crates/engine` (`nova-engine`, pure Rust, no Tauri, no SQLx):**
   - `coverage`: the moved interval functions as a `Coverage` type.
   - `artifact::ArtifactKey`: stage name, stage version, input keys, model id and revision,
     params. Produces the JSON provenance string and its sha256. The translation key is its
     first user.
   - `job`:
     - `Service` (transcribe, translate; dub is reserved for E5, with no code path);
     - expansion of services into stages (translate implies transcribe);
     - the job state machine `queued → running → (waiting ↔ running) → done | failed | cancelled`,
       with illegal transitions rejected.
   - `horizon`: which units are due, given the playhead and a lead window. The translation
     stage's 10 s behind / 90 s ahead rule lives here, with seek handling: a backwards seek
     re-requests, and lines outside the window are dropped from memory.
2. **Translation stage** (desktop `ai_engine/translation_stage.rs`):
   - consumes committed segments from the caption session;
   - batches the due ones (≤ 8) by the horizon rule;
   - translates through `translate_hop` (cache first);
   - sends translated cues to the job's channel.

   It has one in-flight batch, like today's `translation_slot`. It stops with the caption
   session and starts over when the playhead jumps outside the window.
3. **Job API** (desktop `commands/ai_jobs.rs`), with types generated through ts-rs:
   - `ai_job_submit { profileId, media, audioTrack?, trackLang?, fromSec, durationSec?, services, targetLang?, output: Channel<AiJobEvent> } → { jobId }`.
     - It starts (or adopts) the caption session exactly as `start_caption_session` does today.
     - When `translate` is requested, it also starts the translation stage.
   - `ai_job_update { jobId, playheadSec?, targetLang? }`: updates the playhead
     (`set_caption_playhead`); a new target language restarts the stage only.
   - `ai_job_cancel { jobId }`.
   - `AiJobEvent`:
     - `{ kind: 'translated', targetLang, cues: CaptionCue[] }`;
     - `{ kind: 'translation-state', state: 'preparing'|'ready'|'failed', note }`;
     - `{ kind: 'stage', stage, state }`.
   - Source cues keep arriving through the existing `transcription:cues` and
     `transcription:status` events in E1; moving them onto the channel is a later, separate
     step.
4. **Frontend:**
   - `useTranslatedCaptions` stops polling. It submits or updates the job and renders cues from
     the channel, with the same states and notes ("Preparing translation…", failure plus
     retry).
   - `translate_caption_segments` is **removed**, since it has no other caller. This avoids two
     parallel translation paths.

## Likely files

New:
- `crates/engine/{Cargo.toml, src/lib.rs, src/coverage.rs, src/artifact.rs, src/job.rs, src/horizon.rs}`
- `apps/desktop/src-tauri/src/ai_engine/{mod.rs, translation_stage.rs}`
- `apps/desktop/src-tauri/src/commands/ai_jobs.rs`

Changed:
- `caption_session.rs` (coverage import, committed-segment channel)
- `commands/translation.rs` (key builder; batch command removed)
- `commands/mod.rs`, `lib.rs` (command registration), `state.rs` (job registry)
- `features/player/useTranslatedCaptions.ts` and its test
- `docs/ipc-contract.md`
- root `Cargo.toml` (workspace member and dependency)

## Persistence and migrations

- **None.** E1 adds no tables.
- `transcript_translations` keys must not change (golden test).
- The `ai_jobs` table belongs to E3, when jobs outlive a session.

## Concurrency and lifecycle

- One job per player, like the caption session.
- A new submit for another media or session cancels the previous job: same rule and same
  `RuntimeCancellation` as today.
- The committed-segment channel is bounded (capacity 64). If it fills, the stage is behind;
  the caption session never blocks on it. It drops the oldest entries, and the stage recovers
  them from `TranscriptRepository` by horizon. So a slow translator can never slow captions.
- Profile switch, media change, `stop_caption_session` and app quit end the job. The existing
  lifecycle paths call `ai_jobs.stop()` next to `caption_sessions.stop()`.

## AI and resource impact

- Same models, same classes (`Realtime`), same one-batch-at-a-time behaviour.
- One fewer IPC round trip every 300 ms.
- The model lane is unchanged (E2 changes it).

## UX impact

- None intended.
- Possible gain: translated captions no longer depend on the webview's timers. They keep
  flowing through a short UI stall, and line up with the playhead.

## Tests

- **`nova-engine`:**
  - the moved coverage tests;
  - the artifact-key golden test, using the exact legacy translation key string;
  - stage expansion;
  - job state transitions, legal and illegal;
  - the horizon picks the same lines the TypeScript rule picks, as table tests including a
    backwards seek.
- **Desktop (scripted, no models):**
  - the translation stage translates only due lines, in order, at most 8 per batch, with one
    in flight;
  - a cache hit makes no model call;
  - cancel during a batch emits nothing afterwards;
  - a full channel never blocks the caption session;
  - a target change restarts only the stage.
  - The existing `translation_is_scoped_bounded_and_cancelled_with_the_caption_session` test
    is ported to the stage.
- **Vitest:** `useTranslatedCaptions` renders channel cues, keeps the stale-key guard (no flash
  of old text) and its retry path.
- **Checks:** `just lint && just typecheck && just test`.
- **Manual check:** a Blender demo film in Translation and Dual modes, a seek back and forward,
  and a target switch fr → ar.

## Non-goals

- Scheduler changes (lanes, byte budget, memory pressure): E2.
- Whole-title jobs, persistence of jobs, retries: E3.
- Diarization, TTS, dubbing: E4–E5.
- Moving source cues onto the channel.
- Changing caption timing, windows or the ASR worker.

## As built

Four details changed while implementing; each keeps the contract's goal.

1. **No committed-segment channel.** The stage reads due lines from `TranscriptRepository`
   (`segments_overlapping`, a new bounded range query) and is woken by a `Notify` that the
   caption session signals after storing each batch, with a 300 ms poll for playhead moves.
   The store is the source of truth, so there is no queue to overflow and nothing to recover
   after a seek. The caption session can never block on the stage.
2. **The job attaches to the running caption session** rather than starting it.
   `start_caption_session`, prepare/adopt and prewarm are unchanged; `ai_job_submit` needs
   `translate` and the active session's id. Moving the session start onto the job is left for
   the step that moves source cues onto the channel.
3. **No `ai_job_update`.** The stage reads the caption session's live playhead. While
   translating, the player reports it every 300 ms (through `set_caption_playhead`), the rate
   at which it looked at it before, so a seek is followed as quickly as before. A target
   change starts a new job, as the old hook started a new loop.
4. **Coverage stays functions** over `&[(f64, f64)]` (moved verbatim), not a new type, so
   the caption session's code is unchanged apart from its imports.

5. **Review fixes.** Model work runs under a cancellation linked to both the job and its
   session, so a replaced or cancelled job frees the translation slot mid-batch. A job is
   registered before the submit's first await, so ids follow arrival order. Recoverable
   batch errors are retried with backoff, as the old frontend loop recovered by ticking.
   Only invalid input ends the job. Untranslatable lines are skipped.

The job state machine (`nova_engine::job::JobState`) exists and is tested, but the single
playhead job in E1 has no persisted state to drive it; E3's `ai_jobs` table is its first
user.
