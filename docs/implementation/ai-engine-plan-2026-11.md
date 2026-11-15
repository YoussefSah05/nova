# Local AI engine: transcription, translation and dubbing — analysis and plan

Status: proposal, 2026-11-15. Nothing here is implemented. When a section is accepted it becomes
an ADR and a milestone contract (bootstrap §64).

Evidence labels used throughout:
- **[M]** measured on this machine (M3 Pro, 18 GB), with the source named.
- **[V]** a vendor's claim about its own model.
- **[E]** my estimate, to be replaced by a measurement in E0.

## 0. Summary

1. **About 70% of the requested architecture already exists in Nova.** It should be extended,
   not rebuilt. Existing pieces:
   - a central model manager with leases and LRU eviction;
   - a priority governor;
   - persisted bounded jobs;
   - an out-of-process ASR worker;
   - a playhead-driven segment pipeline with cold-start handling;
   - batched, cached translation.

   The missing pieces:
   - a **service-level job graph**, so transcribe, translate and dub compose and reuse results;
   - **scheduling by memory and by compute unit**: today it is one model call at a time,
     process-wide;
   - **diarization**;
   - **speech synthesis**.
2. **15–30 s to first useful output is realistic for all three services, if models are on
   the internal disk.**
   - Transcription already reaches its first caption in 2.1–2.4 s [M].
   - Dubbing is limited by TTS model load and the first line's synthesis, not by ASR.
   - The target cannot be met if a model must first be downloaded (hundreds of MB to GB) or
     loaded from a slow external drive. Installing and prewarming ahead of time are part of
     the design, not an afterthought.
3. **A 90-minute dub takes roughly real time on this hardware.** TTS runs at RTF 0.8–0.9 on
   the models fast enough for the playhead path [M, D0 bench], and speech covers about half of a film [E].
   So the dub must be **driven by the playhead**: it stays ahead of playback and fills the rest
   of the film in the background. It cannot be a batch job the user waits for.
4. **Map each stage to a different processor and run the stages in parallel:**
   - ASR on the Neural Engine, through the Core ML encoder;
   - translation, VAD and diarization on the CPU, through ONNX Runtime;
   - TTS on the GPU, through MLX.

   Today's single "model lane" runs them one after another. Changing this is the largest
   single speed gain.
5. **Several suggested components should change:**

   | Suggested | Recommendation | Why |
   |---|---|---|
   | Whisper Small on MLX | Keep whisper.cpp large-v3-turbo | It is already fast enough and better on Arabic; MLX would add a second ASR runtime |
   | Kokoro | Instant preview voice only | No Arabic, no cloning |
   | pyannote | Fast path: its segmentation model plus a speaker embedding, as ONNX in the existing worker. Quality path: the full pyannote pipeline in the background | A PyTorch stack would stay out of the latency path |
   | Piper | Drop | No voice cloning; quality below the cloning models |
   | SSE / WebSockets | Tauri channels and events | This is a desktop app, not a web server |

6. **Models are chosen on speed and quality only.** The owner's decision of 2026-11-15: Nova is
   a personal, local, non-commercial app, so licences are not a selection criterion.
   - Non-commercial or research-licence models are candidates like any other: IndexTTS-2.5,
     Fish S2 Pro, F5-TTS, NLLB-200, the MMS aligner already shipped.
   - What still rules a model out is technical: speed, memory at 16 GB, language coverage,
     a working Apple Silicon runtime, voice cloning.
7. **No voice model can be trusted to stop or to fit its slot.**
   - Qwen3-TTS 0.6B never emitted its stop token on 2 of 120 lines and produced 655 s of
     audio for each [M, D0].
   - No candidate puts ≥ 85% of lines within ±10% of their slot without help [M].

   So the design needs **generation guards** (§3.7) and **duration fitting**, rather than
   trusting the model.

## 1. What exists today (reusable)

| Requested capability | Existing code | State | Reuse |
|---|---|---|---|
| Central model manager, hot/warm/cold | `model_runtime.rs` `ModelRuntimeManager` | Shared load, leases (`ModelLease`), LRU eviction of idle models, resident-model budget, enable/disable, `prewarm_speech` on user intent, `RuntimeCancellation` | **Core of the model manager.** Extend the budget from a model count to bytes; add a TTS backend kind |
| Resource-aware scheduling, priorities | `resource_policy.rs` `AdmissionController` | Work classes Realtime > Interactive > Explicit > Metadata > Background > Maintenance; ageing (bounded starvation); playback suspends background classes; a model lane of capacity 1 and a job lane of 2 | **Keep the policy.** Replace the single model lane with lanes per compute unit; add memory pressure |
| Bounded, persisted jobs | `crates/jobs` `JobQueue`, `desktop_jobs.rs` | Kick-driven drain, dedup, cancel, recovery at startup | Reuse for whole-title background jobs. **Gap: no retry/backoff** (M16 slice B2) |
| Independent AI worker | ADR-0011 ASR worker (`crates/transcribe/src/streaming/{worker,client,protocol}.rs`) | Nova's own binary with `--asr-worker`. JSON-lines plus raw PCM; deadlines; kill on hang; restart backoff 2 → 60 s; Metal first, then Core ML hot-swap | **Template for the TTS worker.** The same process can host diarization (it already runs ONNX VAD and the aligner) |
| Segment-level streaming pipeline | `caption_session.rs` | Windows from the playhead; 8 s first window; 90 s prefetch; coverage intervals; persisted windows (instant re-watch); prepare/adopt before Play; cancel on media change | **The model for every stage's streaming.** Today it is tied to "one session = the open player" |
| VAD, incremental audio | Silero v5 in the worker; `nova_media::extract_audio_window` (ffmpeg, 16 kHz mono) | Silent windows never reach Whisper | Reuse as is |
| Batched translation | `commands/translation.rs`, `crates/translate` (Opus-MT, Marian ONNX) | Batches of 8 committed segments; en↔fr and en↔ar direct, fr↔ar through English; cache key with source hash and model id/revision | Reuse. Move out of the caption-session lifecycle into the job graph |
| Persisted intermediates | Profile migrations `0007 transcripts`, `0008 transcript_windows`, `0016 transcript_translations` | Transcripts per track key, windows, translations with provenance | Reuse. Add `speaker_turns`, `speakers`, `dub_lines`, `dub_segments` |
| Model manifest and installer | `resources/models.manifest.json`, `model_install.rs`, `nova_core::model_manifest` | Pinned files with sha256, licence and `non_commercial` flags, `est_resident_bytes`, latency class | Reuse. Add TTS, diarization and NLLB entries |
| Progress to the UI | Tauri events `transcription:cues`, `transcription:status`, `translation:*`, `model:download:progress` | Incremental, with absolute times | Keep as compatibility adapters over the new job events |
| Audio delivery | `crates/hls-proxy` (Axum), libmpv | Proxy has a session-scoped HLS rewrite | Dub audio as an alternate HLS rendition (Part B plan, §7) |
| Bench | `tools/ai-bench` (Rust), `tools/dub-bench` (Python, running now) | ASR/MT gates; TTS bake-off with speaker similarity, round-trip WER, duration fit, RTF, memory | The benchmarking strategy in §10 extends both |

**Not present:**
- diarization, speaker identity, TTS, mixing, dub delivery;
- a job graph across services;
- byte-based memory accounting, an OS memory-pressure signal, deadline-based priority;
- retries.

## 2. Critical analysis of the request

1. **"Modular monolith + independent AI workers" is right, but keep the workers few.** Each
   process costs RAM and startup time: a Python and MLX import alone takes several seconds and
   ~0.5–1 GB [E]. Use:
   - **the Nova core** (Rust, Tauri): orchestration, scheduling, model manager, storage, API,
     translation in-process on ONNX Runtime;
   - **the ASR worker** (exists): whisper.cpp, VAD, alignment, plus diarization;
   - **one ML worker** (new, Python and MLX): TTS and, later, source separation.

   Three processes in total. They are separate for **fault isolation** (whisper.cpp `abort()`,
   MLX out-of-memory) and to keep one ONNX Runtime with no second protobuf. Scaling isn't the
   reason.
2. **"Event-driven" should mean a typed stage graph inside the Rust core, not a message bus.**
   Stages pass artifact ids over bounded `tokio::mpsc` channels. The UI subscribes to job
   events. A broker, an actor framework or a network protocol between modules would add latency
   and failure modes and buy nothing on one machine.
3. **SSE/WebSockets: not needed.** The frontend is a webview in the same app, and
   `tauri::ipc::Channel` gives an ordered, per-job, back-pressured stream at lower overhead.
   Add an HTTP/SSE surface only if a non-Nova client must use the engine. It would then live in
   the existing Axum server, behind the session tokens M25 requires.
4. **"Whisper Small on MLX" would make things slower to build and worse to use:**
   - Nova's turbo model is already resident, ready on Metal in 0.24 s, with first caption
     2.1–2.4 s and VOD RTF ≈ 0.05–0.1 [M, caption-timing-2026-10-13, caption-production-2026-11].
   - Small is much weaker on Arabic, the hardest language here.
   - MLX Whisper would be a second ASR runtime to maintain.
   - Small or base q5 in whisper.cpp stays as a **low-memory tier**, used only if E0 shows
     memory pressure.
5. **Speed versus quality is decided by the TTS, not by ASR or translation.** ASR and
   translation are already much faster than real time. Every quality tier (fast, balanced,
   quality) is mostly a TTS choice, plus whether to separate dialogue from music.
6. **The cheapest fast dub is voice-over, not replacement.** Turning the original down by
   10–20 dB and laying the synthetic voice on top needs no source separation and still sounds
   acceptable.
   - Make it the **fast mode** and the fallback.
   - Full replacement (separate dialogue, mute it, mix the dub into music and effects) is the
     balanced/quality mode and starts later.
7. **"First output in 15–30 s" needs a UX decision for dubbing.** Synthesis runs at about real
   time, so the dub can't be ready for minute 1 when the user presses Play at minute 0, unless
   playback waits. Recommendation: **"dub joins"**:
   - playback starts at once with the original audio and the translated captions (both ready
     in seconds);
   - the dub crossfades in when its buffer leads the playhead by ≥ 20 s;
   - the first dubbed line is audible in a preview within the target time.

   The alternative, holding playback for 15–30 s, should be an option.

## 3. Architecture

### 3.1 Process view

```
┌──────────────────────────── Nova app process (Rust, Tauri) ────────────────────────────┐
│ API: Tauri commands + per-job ipc::Channel; legacy events as adapters                  │
│ ┌──────────────┐   ┌────────────────────┐   ┌───────────────────┐  ┌───────────────┐   │
│ │ Job service  │──▶│ Pipeline executor  │──▶│ Resource scheduler│◀─│ Model manager │   │
│ │ (graph, dedup│   │ (stages, bounded   │   │ (lanes per compute│  │ (leases, byte │   │
│ │  reuse, jobs)│   │  queues, deadlines)│   │  unit, mem budget)│  │  budget, LRU) │   │
│ └──────┬───────┘   └─────────┬──────────┘   └───────────────────┘  └──────┬────────┘   │
│        │ Artifact store (SQLite rows + files, content-addressed)          │            │
│        ▼                     │                                            │            │
│   Translation (Opus-MT, ORT, in-process, CPU)                             │            │
└────────────────────────────────┬──────────────────────────────────────────┼────────────┘
          framed stdin/stdout    │                                          │ start/kill
       ┌─────────────────────────▼─────────┐        ┌─────────────────────▼────────────┐
       │ ASR worker (exists, ADR-0011)     │        │ ML worker (new, Python + MLX)     │
       │ whisper.cpp: ANE encoder + Metal  │        │ TTS adapters (fast/balanced)     │
       │ ORT on CPU: Silero VAD, aligner,  │        │ later: dialogue separation       │
       │ + diarization seg + embeddings    │        │ GPU; memory limit set per lease  │
       └───────────────────────────────────┘        └───────────────────────────────────┘
```

### 3.2 Service boundaries (Rust modules, one crate per domain)

| Module | Owns | Built from |
|---|---|---|
| `nova-engine` (new crate) | Job graph, stage traits, artifact keys, executor, scheduler policy | Logic moved out of `caption_session.rs` and `resource_policy.rs` |
| `nova-transcribe` | ASR worker, protocol, streaming policies | Exists; add diarization requests to the protocol |
| `nova-translate` | Opus-MT engines, pivot | Exists; add N-best output for dub length fitting (later) |
| `nova-dub` (new crate) | Dub plan, speaker→voice map, duration fit, mix plan, segment timing, ML-worker client | Part B plan |
| `nova-storage` | Repositories and migrations | Exists; new tables in §6 |
| desktop `commands/ai_jobs.rs` | The API surface | New; existing caption commands become thin wrappers |

### 3.3 Job graph and reuse

A request names the services it wants. The job service expands them into stages and reuses any
artifact whose key already exists:

```
 media+track ──▶ [audio window] ──▶ [VAD] ──▶ [ASR+align] ──▶ transcript ─┬──────────────▶ captions
                                     │                                     ├──▶ [MT] ──▶ translation ──▶ translated captions
                                     └──▶ [diarize] ──▶ speaker turns ─────┤
                                                                           └──▶ [dub plan] ─▶ [TTS] ─▶ [fit+mix] ─▶ dub segments ─▶ HLS rendition
```

Requesting dub alone runs the whole chain. Requesting translate alone after a dub reuses
everything. Artifact key:

```
key = sha256(stage, stage_version, input keys..., model id + revision, params that change output)
```

This generalises the translation `cache_key` that exists today. Changing a model's revision
invalidates only the stages downstream of that model.

### 3.4 Stage execution: playhead-driven, with targets for how far ahead each stage runs

Each stage processes **ranges** (`[start, end)` coverage intervals, as `caption_session` does)
and stops when it is far enough ahead of the playhead:

| Stage | Lead target | Unit | Compute unit |
|---|---|---|---|
| Audio extract and VAD | 150 s | 30 s window (8 s first) | CPU (ffmpeg, ORT) |
| ASR and align | 120 s | window | Neural Engine + GPU (whisper.cpp) |
| Diarize | 120 s, then a background re-cluster of the whole title | window | CPU (ORT) |
| Translate | 90 s | batch of 8 lines | CPU (ORT) |
| TTS | 45 s (minimum 20 s before the dub joins) | one line | GPU (MLX) |
| Fit, mix, segment | 30 s | HLS segment (6 s) | CPU |

**Backpressure** is structural:
- channels between stages are bounded (for example 4 windows or 16 lines);
- each stage waits once it reaches its lead target.

**Background fill.** When playback stops, or every stage has reached its lead target, the job
keeps working from the playhead to the end of the title at Background class, then wraps to the
start. Background work pauses during playback today (`allowed_during_playback`).
- Proposed: keep that, but let a title's *own* job run at Background **only while its
  realtime lanes are idle**.

**Seek** changes priorities; it doesn't cancel the job:
- finished ranges stay;
- in-flight work outside the new window is cancelled at the next unit boundary;
- the new playhead range becomes the most urgent.

### 3.5 Prioritisation: urgency by deadline inside the existing classes

Within a class, order units by **deadline = unit start − playhead** (earliest deadline first):

- Units within the lead target of a playing title get the `Realtime` class.
- An explicit user request ("transcribe this whole title now") gets `Interactive` or
  `Explicit`.
- Library-wide pre-processing gets `Background`.

The existing ageing rule (`AGING_LIMIT`) keeps background work from starving.

### 3.6 Dub start-up: what runs in parallel

Fast mode, warm models, and the user presses Play at position P. Times are from Play.

```
t=0     Play ──▶ video + original audio start at once (never wait for AI)
        ├─ CPU     ffmpeg: first 8 s window from P ─▶ VAD
        ├─ ANE/GPU whisper already hot (prewarmed on the title page)
        └─ GPU     ML worker: TTS model load + 1 warm-up line (started on the title page;
                   if not yet hot, it loads now, in parallel with ASR)
t≈3 s   first transcript window ─▶ captions on screen (transcribe service: done)
        ├─ CPU     speaker embedding of the window ─▶ provisional speaker A + reference clip
        └─ CPU     MT batch ─▶ translated captions on screen (translate service: done)
t≈6–9 s first dubbed line synthesised (TTS hot); t≈15–20 s if TTS was loading
        └─ audible in a "dub preview"; the dub buffer grows while TTS runs ahead
t≈20–30 s dub lead ≥ 20 s ─▶ crossfade original → dub at the next pause ("dub joins")
later   background: diarization re-cluster, title fill to the end, quality re-synthesis
```

Two choices make this fast:
- **Nothing waits for whole-title analysis.** Speaker identity starts provisional, from the
  first window, and is refined in the background. Lines already dubbed keep their voice.
- **Prewarm moves model load off the critical path.** It runs while the user is still on the
  title page (the existing ADR 0014 prepare/adopt pattern, extended to TTS).

### 3.7 Generation guards and the degradation ladder

**Every TTS call has guards:**
- `max_tokens` derived from 2.5× the line's expected duration (from text length and the
  speaker's speaking rate);
- a wall-clock deadline of 3× the line's slot;
- after synthesis, a check: trimmed speech span within [0.5, 2]× slot, and a cheap
  round-trip check on short lines (whisper tiny on the CPU, or the ASR worker when idle).

A failed check means one retry with another seed. If that also fails, the line falls back to
the next route down (or plays the original audio for that line). One bad line never stalls the
job.

**Duration fitting, in order of preference:**
1. The TTS model's own duration control, where it has one (IndexTTS `duration_factor`,
   F5-TTS's explicit length).
2. Speech-rate adjustment through the model's rate prompt.
3. Redistribution into neighbouring pauses (a line may spill up to 0.5 s into the silence
   after it).
4. Time-stretch, at most ±8% (WSOLA/rubberband class).
5. Otherwise, let the line overlap the next slot and duck the overlap.

Quality tier only: re-translate shorter, with N-best plus LLM rewriting (Part B §4).

**Degradation ladder**, per segment, never stalling playback:

| Condition | Action |
|---|---|
| Dub segment ready | Play it |
| Segment late | Original audio for that segment, dub resumes on the next ready segment |
| Lead < 10 s for 30 s | Drop to voice-over mode, which needs no separation |
| Lead < 5 s, or memory pressure *critical* | Translated captions only, original audio; the dub retries at the next scene break |
| ML worker crash | Restart with backoff (ADR-0011 ladder), captions meanwhile |

## 4. Memory management (16 GB target)

The plan budgets for **16 GB** although the development Mac has 18 GB. The 16 GB limit is
enforced through the budget, so the 18 GB machine doesn't hide problems.

| Consumer | Resident | Source |
|---|---|---|
| macOS, WindowServer, webview, Nova UI, libmpv playing 1080p | 5–6 GB | [E], measure in E0 |
| Whisper large-v3-turbo q5_0 (Metal, then Core ML encoder) | ~0.8 GB | manifest `est_resident_bytes` |
| Silero VAD | < 0.05 GB | [E] |
| Aligner (MMS 300M CTC) | ~1.2 GB fp32; evictable when idle | [E] |
| Opus-MT, one direction (two for fr↔ar) | 0.7 GB RSS each | [M] ai22: 692 MB |
| Diarization: pyannote segmentation-3.0 plus a speaker-embedding ONNX | 0.1–0.3 GB | [E] |
| ML worker: Python, MLX and torch imports | 0.5–1 GB | [E] |
| TTS Qwen3-TTS 0.6B bf16 | 2.8 GB RSS | [M] D0 |
| TTS Chatterbox Multilingual fp16 | 4.5 GB RSS, 5.6 GB GPU peak | [M] D0 |
| TTS VoxCPM2 bf16 | 6.3 GB RSS, 12.2 GB GPU peak | [M] D0 |
| Dialogue separation (RoFormer class) | ~1 GB plus activations | [E] |

**Rules:**
1. **A byte budget, not a model count.**
   - `ResourceBudget.resident_models: 2` becomes `resident_bytes`, filled from
     `est_resident_bytes` and corrected by the measured footprint after load.
   - Default AI budget: **7 GB** on a 16 GB Mac; 4 GB in the low-resource profile.
2. **Fast dub fits with everything resident:**

   ASR 0.8 + VAD + MT 0.7 + diarization 0.3 + worker 1 + Qwen3 0.6B 2.8 ≈ **5.6 GB**

   Balanced (Chatterbox) ≈ 7.3 GB. That is at the limit: the aligner and the second MT
   direction must be evicted while it runs. VoxCPM2 does not fit alongside the others. Run it
   only as a stage on its own (quality mode, background).
3. **Cap MLX memory inside the worker.** The D0 bench saw GPU peaks of 11–21 GB for 0.6–1.7B
   models: MLX keeps freed buffers in its cache. Fix:
   - the worker sets `mx.set_memory_limit` and `mx.set_cache_limit` from the lease's grant;
   - it reports its actual footprint after warm-up;
   - the manager trusts the reported figure over the estimate.
4. **Listen to OS memory pressure.**
   - Subscribe to the macOS memory-pressure source: GCD `DISPATCH_SOURCE_TYPE_MEMORYPRESSURE`.
   - On *warn*: stop prefetch beyond the minimum lead and evict idle models.
   - On *critical*: drop the dub to voice-over or captions only, and evict everything that
     isn't leased.

   This closes the M05 gap "no OS memory-pressure signal".
5. **A 90-minute title never loads whole.**
   - Audio is read in windows; transcripts, translations and dub audio are on disk or in SQLite.
   - In-memory state is bounded by the channel capacities in §3.4, a few MB.
   - Diarization keeps one centroid per speaker plus a bounded reservoir of embeddings, not
     every frame.
6. **Weights live on the internal SSD for anything in the fast path.** The external library
   (AI02) is fine for archived or quality-tier models. Loading several GB from a USB drive
   would use up the whole 15–30 s budget.

## 5. Model lifecycle: hot, warm, cold

| State | Meaning | Time to first inference | How a model gets there |
|---|---|---|---|
| **Hot** | Loaded, leased or idle-resident, kernels compiled, warm-up inference done | 0 s | Prewarm on intent; stays until evicted |
| **Warm** | Weights on the internal SSD and likely in page cache; worker process may be alive | Seconds: whisper Metal 0.24 s [M]; Opus-MT 0.3 s [M]; Qwen3 0.6B ~10 s [M, D0 load_sec] | Used recently |
| **Cold** | On the external drive, Core ML encoder not compiled, or not installed | Tens of seconds to minutes: Core ML compile 31–38 s [M, ADR-0011]; download, size-bound | First use |

The D0 load times of 98–158 s for Chatterbox, Qwen3 1.7B and VoxCPM2 probably include the
first Hub download. They must be re-measured warm before they count against the budget.

**Policies:**
- **Prewarm on intent, never speculatively.** This extends `prewarm_speech`:
  - opening a title page with dubbing enabled in preferences prewarms the TTS route for the
    preferred target language;
  - a user with no dub preference never pays for it.
- **Warm-up is part of the load.** One short synthesis, run before the model is marked hot,
  compiles the MLX/Metal kernels. The D0 bench already discards one warm-up job for this reason.
- **Evict by cost, then by age.** Score = reload cost (warm or cold time) × chance of reuse
  (same title or same target language). Leased models are never evicted, as today.
- **Cold start is never on the critical path when avoidable.** Whisper serves on Metal while
  Core ML compiles (exists). In the same spirit, a fast TTS serves the first lines while the
  balanced one loads, then hands over at a sentence boundary. The voice changes once, at a
  pause, so put the hand-over between scenes.

## 6. Data model additions (profile migrations)

| Table | Key | Content |
|---|---|---|
| `ai_jobs` | id | media key, requested services, target language, quality tier, state, priority, created/finished, error |
| `ai_artifacts` | artifact key (sha256) | stage, model id/revision, params JSON, file path or row reference, created, size, last used |
| `speaker_turns` | (transcript, start) | speaker label, end, confidence |
| `speakers` | (media key, label) | centroid embedding (blob), gender/age estimate, chosen reference clip, voice prompt artifact |
| `dub_lines` | (dub track, segment id) | source text, translation id, speaker, slot start/end, synthesised duration, fit method |
| `dub_segments` | (dub track, HLS index) | file, PTS, discontinuity sequence, status |

Artifact files sit under the app data dir, keyed by artifact hash. The size cap and LRU cleanup
run as Maintenance class.

**Speaker voices** stay local only. They are deleted with the dub and never exported; the
Part B rule still holds. A series can match speakers across episodes by centroid distance; this
is opt-in, per series.

## 7. API contract

Tauri commands (typed through ts-rs as usual; errors through `ApiError`):

```ts
ai_job_submit({
  media: { kind: 'movie' | 'episode' | 'live', id: string, audioTrack?: string },
  services: ('transcribe' | 'translate' | 'dub')[],   // dub implies translate implies transcribe
  sourceLang?: 'en' | 'fr' | 'ar' | 'auto',
  targetLang?: 'en' | 'fr' | 'ar',
  quality: 'fast' | 'balanced' | 'quality',
  from?: number,                 // playhead seconds; default 0
  scope: 'playhead' | 'whole',   // playhead = lead targets only; whole = then fill the title
  priority: 'interactive' | 'background',
  output: Channel<AiJobEvent>,   // per-job ordered stream
}) -> { jobId: string, reused: StageName[], estimate: { firstOutputSec: number, totalSec: number } }

ai_job_update(jobId, { playhead?: number, playing?: boolean })   // seek / pause re-prioritises
ai_job_cancel(jobId)
ai_job_status(jobId) -> AiJobSnapshot
ai_jobs_list(filter) -> AiJobSnapshot[]
ai_artifacts_purge({ mediaKey?, olderThanDays? })
```

```ts
type AiJobEvent =
  | { kind: 'state', state: 'queued'|'loading-models'|'running'|'waiting'|'done'|'failed'|'cancelled', reason?: string }
  | { kind: 'progress', stage: StageName, covered: [number, number][], leadSec: number, etaSec?: number }
  | { kind: 'cues', language: string, cues: Cue[] }                  // transcript or translation
  | { kind: 'dub-ready', fromSec: number, toSec: number }            // segments in the HLS rendition
  | { kind: 'degraded', to: 'voice-over' | 'captions', reason: 'memory' | 'behind' | 'worker' }
```

**Timing guarantees:**
- `ai_job_submit` returns once the job row exists and the artifact lookup is done: target
  **< 50 ms** (API response latency).
- Model loading is reported as a state, never as blocking inside the call.

The existing `transcription:cues` and `transcription:status` events are emitted from the same
job, so today's `CaptionOverlay` keeps working while the UI migrates.

## 8. Model selection (by speed and quality; to be confirmed by benchmark)

Each stage has **tiers**:
- **fast**: the playhead path, which must keep the lead;
- **balanced**: playhead path when memory allows;
- **quality**: background only, alone on the GPU, replacing fast output after the fact.

| Stage | Fast | Balanced | Quality (background) | Benchmark next | Ruled out (technical reason) |
|---|---|---|---|---|---|
| ASR | whisper.cpp large-v3-turbo q5_0, Core ML encoder (in Nova) | same | same with beam 5 (VOD WER en 0.162 → 0.100 [M]) | Parakeet-TDT 0.6B v3 on MLX for en/fr (no Arabic); whisper small/base q5 as a low-memory tier | MLX Whisper (second ASR runtime, no gain) |
| VAD | Silero v5 (in Nova) | same | same | — | — |
| Word timing | Whisper DTW (in Nova) | MMS 300M CTC aligner (in Nova) | MMS | — | — |
| Diarization | pyannote segmentation-3.0 + WeSpeaker/3D-Speaker embedding, ONNX in the ASR worker, online clustering | same | pyannote community-1 full pipeline over the whole title, then re-cluster | DER on the Blender films and a TV sample | Streaming Sortformer (NeMo/CUDA, no Mac runtime; 4-speaker cap) |
| Translation | Opus-MT Marian ONNX (in Nova), int8 | same, 2-best | NLLB-200 distilled 1.3B **via ONNX on the same ORT** (direct fr↔ar, no English pivot) + local LLM rewrite to fit timing (Qwen-class 3–4B through llama.cpp, out of process) | NLLB-600M/1.3B chrF++ and COMET against Opus-MT on FLORES and dialogue; LLM fit rate within ±10% | CTranslate2 in-process (the Phase 7 protobuf crash with ORT) |
| TTS en/fr | Qwen3-TTS 0.6B (with the §3.7 guards) | Qwen3-TTS 1.7B (best fr WER in D0) | Fish S2 Pro or IndexTTS-2.5 (en only), whichever wins the blind A/B | F5-TTS MLX (explicit target length: the duration problem); Kokoro + OpenVoice v2 as a very fast clone | Voxtral TTS (no cloning in the MLX port); XTTS-v2, Piper (quality) |
| TTS ar | Chatterbox Multilingual | VoxCPM2 (best Arabic CER 0.03 in D0) | IndexTTS-2.5 (emotion and duration control, best published cross-lingual into Arabic [V]) or Fish S2 Pro | — | Qwen3-TTS (no Arabic) |
| Instant preview voice (no cloning) | Kokoro-82M en/fr | — | — | — | — |
| Dialogue separation | none (voice-over mode) | Mel-RoFormer vocals in 1–3 s chunks with overlap-add | best RoFormer / DnR class over the whole title | SDR and listening tests on the Blender films | — |

Fish S2 Pro and IndexTTS-2.5 run at RTF 3–8 here [M, smoke], and Fish peaks at about 18 GB on
the GPU (uncapped cache) [M]. That is why they are quality-tier only: they would lose the lead
in the playhead path, and on 16 GB they must run alone.

**D0 bench so far** (40 FLEURS lines per direction, gold translations; [M]):

| Model | Voice similarity (WavLM-SV) | Round-trip error into en / fr / ar | Lines within ±10% of slot | RTF | GPU peak* |
|---|---|---|---|---|---|
| Human, other speaker | 0.55–0.69 | 0.06 / 0.06 / 0.07 | 5–30% | — | — |
| Qwen3-TTS 1.7B | 0.93–0.97 | 0.05 / 0.07 / — (no Arabic) | 12–35% | 0.8 | 11.2 GB |
| Chatterbox Multilingual | 0.84–0.96 | 0.05–0.10 / **0.17** / 0.05–0.14 | 5–35% | 0.9 | 5.6 GB |
| VoxCPM2 | 0.83–0.96 | 0.05 / 0.10 / **0.03** | 7–23% | 0.8 | 12.2 GB |

\* GPU peaks are uncapped MLX cache. They will be re-measured with limits.

Smoke runs of five lines each [M]:
- IndexTTS-2.5: RTF 2.9–7.9; each new speaker reference costs ~10 s of preprocessing, which is
  cached per speaker in the app.
- Fish S2 Pro: RTF 3.2–5.7; GPU peak 18 GB.

The full runs and their scores are in progress.

**What the bench shows so far:**
- Every model fails the duration gate without timing control, so length fitting is mandatory.
- No model reaches RTF < 0.5 yet.
- Qwen3 0.6B ran away on 2 of 120 lines (655 s each).
- Streaming first-audio and the Qwen3 0.6B scores are still running.

## 9. Latency: definitions and targets on 16 GB Apple Silicon

| Term | Definition | Measured from → to |
|---|---|---|
| **API response latency** | The command is accepted | IPC call → `jobId` returned |
| **Model startup latency** | A model can serve | First lease request → model hot (warm-up done) |
| **Time to first useful output (TTFUO)** | The user sees or hears something real | Submit → first caption cue / translated cue / audible dubbed line |
| **Total processing time** | The whole title is done | Submit → last artifact for the full duration |

| Service | API | Model startup (hot / warm / cold) | TTFUO target (warm) | Total, 90 min title |
|---|---|---|---|---|
| Transcribe | < 50 ms | 0 / 0.24 s Metal [M] / +31–38 s Core ML compile, in the background [M] | **≤ 5 s** (2.1–2.4 s measured, without network [M]) | ~10–15 min: ASR RTF 0.05–0.1 plus alignment ~0.08 [M/E] |
| Translate (with transcribe) | < 50 ms | +0.3 s Opus-MT load [M] | **≤ 6 s** (one batch of 8 at ~180 ms p50 per line [M]) | +4–6 min: ~1,500 lines × 180 ms on one thread [E]; 2× for fr↔ar |
| Dub, fast (voice-over) | < 50 ms | +ML worker start 3–8 s [E] + Qwen3 0.6B load ~10 s [M] + warm-up | **≤ 20 s** to the first audible line; ≤ 30 s to reach a 20 s lead before the dub joins | ≈ 0.45–0.55 × title length (TTS RTF 0.8–0.9 × ~55% speech [E]) ≈ 40–50 min, playhead-driven |
| Dub, balanced (with separation) | < 50 ms | + separation model load [E] | ≤ 30 s | ≈ 60–80 min [E] |

**Dub TTFUO budget, warm:**

| Step | Time | Source |
|---|---|---|
| First audio window | ~1–3 s | depends on network |
| ASR of the first 8 s window | 2.4 s | [M] |
| Translate one line | 0.2 s | [M] |
| Pick a reference clip from that window | ~0.1 s | [E] |
| TTS of a 3 s line at RTF 0.8 | 2.4 s, or ~1 s to the first streamed chunk | [E] |
| **Total with TTS already hot** | **≈ 6–9 s** | |
| **Total with TTS loading in parallel with ASR** | **≈ 15–20 s** | |

## 10. Bottlenecks and trade-offs

1. **TTS throughput.** It is the critical resource, and it shares the GPU with video
   composition. Mitigations:
   - synthesise only speech, so the work scales with dialogue density, not running time;
   - batch short lines per speaker, if an adapter supports it;
   - voice-over mode when behind;
   - quality tier only in the background.
2. **Model load from cold.** Install and prewarm ahead (§5). A fast-path model on the external
   drive misses the target.
3. **Arabic.** Qwen3-TTS has no Arabic; Chatterbox's Arabic is acceptable, VoxCPM2's best but
   heavy; fr↔ar translation costs two Opus-MT hops (NLLB in the quality tier is direct). Arabic dubbing should be expected to arrive later
   and sound weaker in fast mode.
4. **Memory at 16 GB.** Balanced mode is at the limit (§4). Memory pressure must degrade
   gracefully rather than swap. Unbounded inputs are just as dangerous: a single 655 s runaway
   line got the bench's scoring process killed (`Killed: 9`). Every stage bounds the input it
   accepts (§3.7).
5. **Thermals on 90-minute jobs.** Sustained GPU and Neural Engine load on a laptop throttles.
   Measure RTF drift over a 90-minute soak, not just on short clips.
6. **Diarization quality on TV mixes.** Music and overlapping speech confuse segmentation.
   Background re-clustering may relabel speakers after their lines were dubbed. Rule: once a
   speaker's voice is used for a dubbed line, keep it for the session; correct only lines not
   yet synthesised.
7. **Packaging the ML worker.**
   - A Python environment adds ~1–2 GB to install and a signing and notarisation burden.
   - Alternatives: MLX Swift/C++ ports of a single TTS, or an ONNX TTS in ORT.
   - Recommendation: Python and MLX for E5–E6 (fastest route to the best models); revisit
     native ports once one model is chosen.
8. **Trade-off taken: one process-wide translation thread, no GPU MT.** Opus-MT on the CPU
   leaves the GPU to TTS. MT is never the bottleneck at ~180 ms per line.

## 11. Benchmarking strategy (this hardware)

These extend `tools/ai-bench` (ASR/MT, Rust) and `tools/dub-bench` (TTS, Python). Every number
in §9 marked [E] gets a measurement.

1. **Latency protocol for each component:**
   - *cold*: first run after a reboot, or a fresh path for the Core ML compile, as ADR-0011 did;
   - *warm*: the process was restarted, weights stayed on disk;
   - *hot*: second call in the same process.

   Each runs 5 times; report p50/p95. Network is excluded, using local audio.
2. **End-to-end time to first useful output.** A harness drives the real job API in the
   release app:
   - **submit → first cue**, **submit → first translated cue**, **submit → first dub audio**;
   - each in warm and hot states, from three start points (0 min, 45 min, a seek).
3. **Throughput and lead.** Over a 90-minute soak, record each stage's lead over the playhead
   once per second, and RTF drift. Pass: the dub lead never drops below 10 s in fast mode.
4. **Memory.**
   - Physical footprint per process (`footprint` / `task_info`) and MLX `get_peak_memory`
     under explicit limits.
   - Pass: the whole app stays under 16 GB minus the OS baseline, with no swap growth
     (`vm_stat`) during the soak.
5. **Quality gates:**
   - ASR WER/CER;
   - translation chrF++/COMET;
   - TTS speaker similarity with two models (WavLM-SV plus a second embedding, to check the
     ranking), round-trip WER/CER, share of lines within ±10% after fitting;
   - a blind listening A/B (you).
6. **Data:**
   - FLEURS en/fr/ar (in place);
   - the three Blender open films (CC BY, already a demo profile);
   - one public-domain feature-length film for the 90-minute soak (for example *Night of the
     Living Dead*, 1968, 96 min, en);
   - long-form fr/ar from your own provider streams, measured locally, never stored in the
     repo.
7. **Thermal and power.** `powermetrics` gives per-unit GPU/ANE/CPU load but needs `sudo`. I
   will ask before running it.

## 12. Implementation roadmap

Each step is its own milestone, following the §64 contract (implementation contract,
validation, independent review, status doc update). The order follows dependencies; no step
rebuilds working code.

| Step | Scope | Reuses | Exit gate |
|---|---|---|---|
| **E0 Bench completion** (in progress) | Finish D0 (streaming first audio, Qwen3 0.6B, memory under MLX limits); add Kokoro + OpenVoice, the ONNX diarization pair, warm load times, OS baseline memory | `tools/dub-bench`, `tools/ai-bench` | Every [E] in §9 for fast mode replaced by [M]; route ADR |
| **E1 Engine core** | `nova-engine`: stage trait, artifact keys and store, job table, API and Channel. Move `caption_session` and translation onto it with **no behaviour change** | caption_session windows and coverage, translation cache keys | All existing caption/translation tests pass; first-caption time unchanged |
| **E2 Scheduler** | Lanes per compute unit; byte budget; memory-pressure source; deadline priority; segment retry with backoff (closes M05/M16 B2 gaps) | `AdmissionController`, `ModelRuntimeManager` | Scripted tests: ASR+MT+TTS-fake run concurrently; pressure evicts; ageing still bounds starvation |
| **E3 Whole-title jobs** | `scope: 'whole'` for transcribe and translate; resumable after quit; reuse between services | `JobQueue`, transcript tables | A 90-minute title transcribes and translates in the background without leaving memory bounds; resumes after quit |
| **E4 Diarization** | Segmentation and embedding ONNX in the ASR worker; online clustering, then a background re-cluster; `speakers` and `speaker_turns` | ADR-0011 worker, ORT | DER measured on the Blender films and a TV sample; voice stays stable within a title |
| **E5 Fast dub** | ML worker (protocol from ADR-0011); TTS adapter for the E0 winner; dub plan and voice-over mix; "dub joins" in the player; prewarm on intent | `nova-dub` per the Part B plan, hls-proxy | First audible dubbed line ≤ 20 s warm; lead ≥ 10 s held over the 90-minute soak; worker crash falls back to captions with no stall |
| **E6 Full dub** | Dialogue separation; replacement mix with loudness matching; HLS alternate rendition; balanced tier | Part B §6–7 | Blind A/B preference over voice-over; ≤ 30 s TTFUO |
| **E7 Quality and live** | Quality tier in the background, LLM length fitting, streaming diarization for live, stream delay | Part B D3–D4 | Per the Part B plan |

## 13. Decisions

| Decision | Choice | Status |
|---|---|---|
| Licences | Not a selection criterion: a personal, local, non-commercial app | Owner, 2026-11-15 |
| Selection criterion | Speed and latency first, then quality, on 16 GB Apple Silicon | Owner, 2026-11-15 |
| Dub start | "Dub joins" by default; "hold playback until the dub is ready" as a setting | Proposed default |
| ML worker | Python + MLX, uv-locked, out of process; native ports revisited once one TTS wins | Proposed default |
