# E3: whole-title jobs — implementation contract

Date: 2026-11-16. Status: E3a and E3b implemented (see **As built** and **E3b**); the manual film check is open. Part of the local AI engine plan
([ai-engine-plan-2026-11.md](ai-engine-plan-2026-11.md), §3, §6, §7 and §12). Branch:
`feat/engine-whole-title`, off `main` (E1 and E2 merged).

## Goal

Transcribe a whole title, and optionally translate it, in the background, with nobody watching:
- the job survives quitting the app and carries on from where it stopped;
- it stays inside the E2 memory budget and never delays playback or live captions;
- a later request (the player, another job, dubbing in E5) reuses everything it produced.

Exit gate (plan §12): a 90-minute title transcribes and translates in the background without
leaving memory bounds, and resumes after quit.

## Existing code to reuse

| Code | What E3 does with it |
|---|---|
| `caption_session.rs` window loop: extraction, VAD + Whisper + CTC alignment, overlap stitch, language confirmation, `transcript_windows` coverage, EOF evidence, retry ladder | **Runs whole-title transcription unchanged.** A session gains a *title* mode instead of a second ASR loop |
| `transcripts`, `transcript_segments`, `transcript_windows`, `complete` | The job's progress *is* this coverage. Resume is a re-read of the windows |
| `transcript_translations` (cache keyed by segment, target, backend) and `translate_lines` | Whole-title translation goes through the same cache, so the player's translated captions hit it |
| `nova_jobs::JobQueue` + `jobs` table (`queued → running → done/failed`, attempts, `last_error`, `requeue_running`) | Durable job rows, one drain at a time, recovery of `running` rows on the next start |
| `DesktopJobs` + `JobSlot` (job lane, `checkpoint`, yields during playback by class) | The new queue lives next to the import, guide and enrichment queues |
| E2 admission (lanes, byte budget, memory pressure, deadlines) | Unchanged. Title work asks for model time at `WorkClass::Explicit`, below `Realtime` and `Interactive` |
| `nova_media::probe_stream` | Duration of the title when the caller does not know it |

## Missing behaviour (what E3 adds)

1. **One writer per transcript** (`ai_engine/transcript_writer.rs`). Two loops appending to the same
   transcript would duplicate lines. Writers take a per-key lock, keyed by
   `(profile, media kind, media id, audio track)`:
   - a **player** session (start or prepare) *pre-empts*: it cancels the title job's in-flight
     window, then holds the lock for its whole life;
   - a **title** job holds the lock for one window at a time. When pre-empted it drops the window
     (nothing is stored), waits for the player to leave, re-reads coverage and carries on.

   So watching a title while its job runs is never slower, and nothing is transcribed twice.
2. **Title mode for the caption session loop:**
   - no playhead: the loop fills gaps from 0 to the end;
   - no `transcription:*` events; progress goes to a callback instead;
   - model work at `Explicit`;
   - never downloads a model (the job fails with "download the speech model first");
   - a `JobSlot` checkpoint between windows;
   - marks the transcript `complete` as today.
3. **Whole-title translation** (`ai_engine/title_translation.rs`):
   - walks the transcript's lines in order, in batches of 8, through `translate_lines` (cache
     first) at `Explicit`, with no deadline;
   - checkpoints between batches;
   - skips lines the translator cannot take, as the player's stage does.

   `TranslateContext` gains the work class; the player keeps `Realtime`.
4. **Title job queue** (`ai_engine/title_job.rs`, kind `ai_title`):
   - The payload is JSON with ids only:
     `{ mediaKind, mediaId, audioTrack?, trackLang?, durationSec?, services, targetLang? }`.
   - The handler runs the stages in dependency order (`nova_engine::job::stages`):
     1. transcribe, skipped when the transcript is `complete`;
     2. translate, when asked.
   - An identical active request is not queued twice (`enqueue_unique`).
   - Cancel removes a queued row, or stops a running one at the next window or batch; the row is
     recorded as failed with `cancelled`.
   - The job's state follows `nova_engine::job::JobState`. The row stores
     queued/running/done/failed; `waiting` (pre-empted or suspended) and `cancelled` are derived
     for the API.
5. **API** (`commands/ai_jobs.rs`, types through ts-rs):
   - `ai_title_job_submit { profileId, mediaKind, mediaId, audioTrack?, trackLang?, durationSec?, services, targetLang? } → { jobId, reused: Stage[] }`
     - `reused` lists stages already complete (transcript complete; every line translated).
     - Validation: VOD only (movie or episode); `translate` needs en/fr/ar.
   - `ai_title_job_cancel { profileId, jobId }`.
   - `ai_title_jobs_list { profileId } → AiTitleJob[]`:
     `{ jobId, mediaKind, mediaId, services, targetLang?, state, stage?, coveredSec, durationSec?, translated?, error? }`.
   - Event `ai:title:progress` (colon-namespaced) carries the same snapshot, at most every 2 s
     per job plus on every state change.

## Deviation from the plan (recorded on purpose)

- **No `ai_jobs` table.** The plan's §6 row needs: id, media key, services, target, state,
  priority, created/finished and error. The existing `jobs` table already has all of these
  (payload JSON, state, priority, `created_at`, `finished_at`, `last_error`, attempts), and
  `JobQueue` already recovers it after a crash. A second table would mean a second recovery path.
- **Separate title commands** instead of `ai_job_submit { scope: 'whole' }`. The playhead job is
  bound to a caption session and a `Channel`. A title job outlives every window, so it reports
  through an app event and is listed per profile.
- **Quality tier and priority parameters wait for E5.** E3 has one tier, and every title job
  is `Explicit` (the user asked for it).

## Persistence and migrations

None. The job rows, transcripts, coverage and translations use existing tables.

## Concurrency and lifecycle

- One title job runs at a time per profile (`JobQueue` drain), plus the shared job lane across
  kinds.
- `Explicit` is allowed during playback. Model time is ordered by class, so the player's
  `Realtime` windows and translation batches always go first on each lane. Under memory pressure
  `Critical`, `Explicit` is still admitted, but it never goes over budget (E2).
- Quit: the running row stays `running`; the next start requeues it (`requeue_running`), and the
  transcription resumes at the first gap. The cancelled window was never stored.
- Profile switch: a profile's queues are not torn down today. Title jobs follow that rule.
- A playlist refresh that renumbers `media_id` keeps the cache through `content_key`, as today.

## AI and resource impact

- Whisper, VAD and the aligner on the accelerator lane at `Explicit`. Translation on the CPU lane.
- Peak memory: the same models as live captions, which stay inside the E2 budget. Nothing is held
  across windows except the coverage list.
- Disk: about 1–2 MB of rows per film, plus the existing per-transcript VTT and JSON files.

## UX impact

- Backend and API in this slice (**E3a**).
- The UI entry (title page: "Prepare captions for the whole film", target language, progress,
  cancel) is **E3b**, a follow-up slice once the API is reviewed.
- The player, when opened on a title whose job is complete, shows captions instantly from the
  cache, as for any re-watch.

## Tests

- **Writer lock:**
  - a player pre-empts a title window, and the title window's result is discarded;
  - the title job waits while a player holds the key, then resumes;
  - different keys don't block each other.
- **Title translation (scripted translator):**
  - every translatable line is translated once, in order, in batches ≤ 8;
  - a second run makes no model call (cache);
  - cancel stops between batches;
  - an error is retried with backoff and then fails the job.
- **Job handler (scripted stages):**
  - stages run in dependency order;
  - a complete transcript is reused;
  - cancel marks the job failed with `cancelled`;
  - a duplicate submit is not queued;
  - a row left `running` is requeued on recovery and finishes.
- **Payload:** serde round-trip, validation errors.
- **Checks:** `just lint && just typecheck && just test`.
- **Manual check:** submit a Blender demo film through the command, watch `ai:title:progress`,
  quit midway, restart, see it resume, then open the player and get instant captions and
  translations.

## Non-goals

- Diarization (E4), TTS and dubbing (E5+).
- Live channels (they have no end).
- Moving the player's caption session onto the job API.
- Job retries for the playhead job (the B2 gap): title jobs get per-unit backoff from the
  existing loops, and the job-level retry policy stays its own slice.

## As built (E3a)

Where the implementation differs from the contract above:

1. **`existing` instead of `reused`.** Submit answers `{ jobId, existing }`. Whether the
   stages reuse stored work is only known once the job resolves the stream (content key),
   so it shows in progress instead: a complete transcript finishes the transcribe stage
   at once, and cached lines finish translation without a model call.
2. **The writer lock spans a whole run, not one window.** A title run holds the key from
   start to end, and a player pre-empts it by halting the run. Holding it per window
   would add a lock round-trip per window for no gain, because a halted run already
   stores at most the window it was finishing, before the player reads coverage.
3. **`JobSlot::yielding_to_peers`.** On the low-resource budget the job lane has a single
   slot, and imports run at `explicit` too. A slot opted in gives way at its checkpoints
   to waiting jobs of the same class as well, so an import waits for one window, not a
   film. Only title jobs use it.
4. **Retry backoff is a parameter** of the title translation run (`Backoff::stage()` in
   the app), so tests use millisecond waits rather than a paused clock. A paused clock
   would advance sqlx's pool timeouts.
5. **Generated types stay self-contained.** `AiTitleJob` spells its service, state and
   stage fields as literal unions. Engine types derive TypeScript only in their own
   crate's tests: re-exporting them from the desktop crate wrote them to the wrong
   folder.
6. **Review fixes:**
   - **Writer key:** the writer lock is keyed by the stream's content key, as the
     transcript is, not by catalog entry. Two entries of one stream share a transcript,
     and with the old key they could both have written to it.
   - **Slot while pre-empted:** a pre-empted run releases its job slot while it waits
     for the player (`JobSlot::release`).
   - **Completion race:** a run that completed just as a player arrived counts as
     complete.
   - **Cancel result:** cancelling a claimed job that has not started reports `true`,
     and it stops on start. These early cancels are kept in a bounded queue, oldest
     dropped first.
   - **Player status:** the player shows "Preparing model" while it waits for a job to
     let go.
7. **Title jobs pause during playback.** This changes the contract's "`Explicit` is
   allowed during playback". A title job reads the stream from the provider, and IPTV
   accounts often allow one or two connections, so a job running beside playback could
   cut off what the user is watching. It also delays the player's captions on the
   accelerator lane for up to one window decode. The job slot is now `Background` class:
   jobs run while nothing plays, and pause at their next window when playback starts.
   Model work stays `Explicit`. A setting to allow it during playback (for providers
   with spare connections) is a possible follow-up.
8. **Known limitation:** a title with no speech creates no transcript, so a new request
   transcribes it again. This is rare (silent films, music-only items).
9. **`waiting`** was not reported at first; it is now (see **Paused jobs** below).

### Validation

- Rust: `cargo test --workspace` 914 passed before the review fixes, and the desktop
  library tests (274) after them; clippy (`-D warnings`) clean on the
  touched crates; `cargo fmt` clean.
- TypeScript: `tsc --noEmit`, ESLint and Vitest (419 tests) pass.
- New tests:
  - writer lock: 6;
  - title translation: 5;
  - title jobs: 10, including requeue after a quit and cancel between claim and start;
  - peer-yielding job slot: 1.
- Not yet run: the manual check on a demo film, which needs the app running (see Tests).

## E3b: title page entry (2026-11-16)

**Where:** the movie page, on a row under the hero's actions. It is not added to the
action row itself, which already holds Play, Watchlist, Favourite, Trailer and Audio.

**What it shows:**
- **Idle:** a **Prepare captions** menu with Captions only, or Captions plus English,
  French or Arabic. A footnote says the job runs on this Mac, in the background, and
  pauses while something plays.
- **Queued or running:** what the job is doing, then **Cancel**:
  - "Waiting to start";
  - "Transcribing · 34 of 92 min", with a progress bar;
  - "Translating to French · 610 of 1,480 lines", with a progress bar.
- **Done:** "Captions ready" or "Captions and French translation ready", with the menu
  still there for another language.
- **Failed:** "Couldn't prepare captions: <reason>", with the menu to try again.
- **Cancelled:** nothing; the menu returns.

**How it works:**
- The job uses the audio track chosen on the page; the default track sends no index.
- Code:
  - `useTitleJob` reads `ai_title_jobs_list` once per profile and then applies
    `ai:title:progress` events to that cache.
  - `TitlePrepare` is the row.
  - `titleJobText` holds the wording.
- Episodes are not wired yet. The hook and component take `mediaKind: 'episode'`, but
  the episode list has no place for a per-episode row, so this waits for the series page
  design.

**Checked:**
- In headless Chrome at 1024×600, 1280×720 and 1920×1080, on a temporary preview page
  with mocked IPC (deleted after). The running state first showed Cancel before the
  status; it now comes after.
- Vitest: 7 new tests, 426 in total; `tsc` and ESLint are clean.

### E3b review (2026-11-16)

Fixed:
1. A job that finished while no title page was open still showed as running: the list is
   now read again whenever a title page opens.
2. A list read just before a job's last event could replace that final state; a cached
   finished job now wins over an older running copy of it.
3. A submit or cancel error stayed on screen after the page moved to another title; errors
   are cleared per title, and cancel errors are now shown.
4. Every progress step was announced to screen readers; one hidden status line now
   announces state changes only (queued, preparing, translating, ready, failed).
5. No audio track and the default track (0) were treated as different audio.
6. A newer cancelled job hid an older finished one; the row shows the newest job that was
   not cancelled.
7. Keyboard focus fell to the page when the row swapped the menu for Cancel (or back); it
   now moves to the row's new control.

Not fixed: the backend does not report `waiting`, so a job paused for playback still
reads as running.

## Paused jobs (2026-11-16)

A job that stops at a checkpoint now says so.
- **Backend:** `JobSlot::checkpoint_reporting` tells the job when it has to wait, and why
  (`SlotWait`: `playback`, `memory` or `busy`, from `JobSlot::wait_reason`), and when it
  goes on. Nothing is reported when the checkpoint does not wait, or when the job is
  stopped while it waits. Both the transcription windows and the translation batches use
  it. A run pre-empted by the player of the same title reports `playback` until it gets
  the title back.
- **Event:** `ai:title:progress` carries `state: 'waiting'` and `waitReason`; `running`
  and `waitReason: null` follow when the job goes on.
- **Title page:** "Paused while something plays · 34 of 92 min", "Paused while memory is
  low" or "Paused for other work", with a pause icon, a grey progress bar and Cancel.
  Screen readers hear "Captions paused".
- **Not covered:** a job still queued (never started) during playback reads "Waiting to
  start" without a reason.
- **Tests:** 1 resource policy test (the reasons, resuming, stopping while paused), 1
  title job test (the waiting snapshot and its reset), 1 Vitest test.

**Review (2026-11-16):** no blocking defects. Fixed:
- a job holding no slot (after a pre-emption) now reports `busy` when another job is
  queued for the lane;
- a pre-empted run no longer flips Waiting, Running, Waiting when playback ends just after
  the player lets go: it clears the pause only once nothing holds it back.

Accepted:
- the reason is read once per wait, so a wait that starts for playback and continues for
  memory still says playback;
- the decision and the wait read the policy separately, so a rare change in between can
  flicker or go unreported for one checkpoint.
