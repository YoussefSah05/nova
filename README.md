<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/png/nova-lockup-dark.png">
  <img alt="Nova" src="docs/assets/brand/png/nova-lockup-light.png" width="340">
</picture>

**A local-first IPTV player for macOS, with on-device AI for captions, translation and search.**

[![CI](https://github.com/YoussefSah05/nova/actions/workflows/ci.yml/badge.svg)](https://github.com/YoussefSah05/nova/actions/workflows/ci.yml)
![Status: alpha](https://img.shields.io/badge/status-0.2.0--alpha-orange)
![Platform: macOS 14+ Apple Silicon](https://img.shields.io/badge/platform-macOS%2014%2B%20%C2%B7%20Apple%20Silicon-black)
![Rust · Tauri 2 · React 19](https://img.shields.io/badge/Rust%20%C2%B7%20Tauri%202%20%C2%B7%20React%2019-B7410E)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[Why Nova](#why-nova) · [Highlights](#highlights) · [Tour](#a-short-tour) ·
[Architecture](#architecture) · [Getting started](#getting-started) · [Status](#status) ·
[Use cases](docs/showcase/use-cases.md) · [Docs](docs/README.md)

</div>

![A film playing in Nova with its English line and the French translation underneath](docs/assets/screenshots/captions-translated-demo.webp)

<sub>A frame from the [recorded demo](docs/assets/demo/nova-intelligence-demo.mp4) (release build,
13 October 2026) on the open film *Tears of Steel* (CC BY 3.0, Blender Foundation). Whisper wrote
the English line and Opus-MT translated it to French, both on the Mac. The numbered card at the
top is a chapter title added in the video edit, not part of the app.</sub>

---

## Why Nova

A nova is a faint star that suddenly flares bright. Nova does that to a playlist. IPTV playlists
are huge and provider-shaped: tens of thousands of rows named like `FR| Inception (2010) 4K`,
repeated across groups, with no artwork, no subtitles and no idea what language anyone speaks.
Nova turns that into a library of films, shows and live channels, then makes what is in it
understandable: speech becomes timed captions, captions cross into English, French or Arabic,
and search matches what you mean as well as what you typed.

It is for people who bring their own M3U or Xtream playlist and want it to feel like a streaming
service without handing their viewing or credentials to one. Everything runs on the Mac: the
library, the history and the models. The AI is optional by design. If a model is missing,
disabled or fails, browsing, playback and exact search keep working.

## Highlights

- **Import at playlist scale.** M3U, Xtream (`get.php` routed through the JSON API, with live,
  films and series fetched in parallel) and XMLTV guides, with progress streamed to the UI.
  On one real provider, 42,212 entries imported in about 2.1–2.4 s
  (`cargo run -p nova-xtream --example probe`, measured twice on the author's Mac).
- **Captions for any film, timed to the word.** Whisper large-v3-turbo runs in a resident worker
  process; Silero VAD skips windows without speech and an MMS-300M CTC forced aligner places each
  word on the audio ([ADR 0014](docs/adr/0014-caption-timing-and-cold-start.md)).
- **Translated captions.** Opus-MT on ONNX Runtime translates captions sentence by sentence
  between English, French and Arabic, routing French ↔ Arabic through English, and shows the
  translation alone or under the original line.
- **Hybrid search.** SQLite FTS5 (BM25) and multilingual-E5 embeddings are fused with reciprocal
  rank fusion (`k = 60`, `crates/search`); without the embedding model, search falls back to
  lexical results. The same fusion searches a title's dialogue and seeks the player to the line.
- **Native playback behind a closed proxy.** libmpv renders into a `CAOpenGLLayer`; streams pass
  through a session-scoped local HLS proxy (Axum) that serves opaque per-session ids and fetches
  only what the session's manifests named. A Rust playback coordinator owns resume, progress,
  next episode and recovery.
- **Governed local AI.** Model calls run on a CPU lane and an accelerator lane under a resident
  byte budget (7 GB by default, 4 GB in the low-resource profile), with least-recently-used
  eviction, macOS memory-pressure handling, and background work that waits while something plays.
- **Secret-free UI boundary.** Provider URLs and credentials stay in Rust. The webview gets opaque
  ids and a loopback locator, and logs reduce URLs to `scheme://host` (`log_redaction.rs`).

## A short tour

| | |
|---|---|
| ![Search results for "astronauts lost in space" across films and shows](docs/assets/screenshots/search-hybrid-catalogue.webp) | ![Player with the dialogue search panel listing 13 timed matches](docs/assets/screenshots/player-dialogue-search.webp) |
| **Hybrid search** on the author's real ~42k-entry library: a descriptive query finds films whose titles never say it. | **Dialogue search** inside the playing title. The 13 matches are Nova's own transcript of an original synthetic-speech sample; choosing one seeks the player. |
| ![A beIN Sports channel family on the programme guide timeline](docs/assets/screenshots/live-guide-epg.webp) | ![A film page with versions, audio language, cast and actions](docs/assets/screenshots/title-detail-versions.webp) |
| **Live channel families** on an XMLTV timeline, with now/next and the variant Nova remembers. | **Title page** with TMDB enrichment, the audio language confirmed from the stream, and the version Nova picks. Source name redacted. |

<sub>Real captures from 11–12 October 2026, with the top bar (profile name) cropped. The interface
has since been redesigned (NOVA Spatial, November 2026); captures of the current interface are
still to be made. More workflows, each with its screenshots, are in
[docs/showcase/use-cases.md](docs/showcase/use-cases.md).</sub>

## Architecture

Nova is a Cargo and pnpm workspace. One Tauri 2 app owns every user-facing feature; 20 library
crates hold the domain logic. The crate edges below are read from each `Cargo.toml` (`nova-*`
path dependencies; dev-dependencies and tools left out). The app box is split by its own
modules; it depends on every crate except the two library-only ones.

```mermaid
flowchart TB
    UI["React 19 UI<br/>apps/desktop/src"]
    subgraph APP["apps/desktop/src-tauri (Tauri 2 main process)"]
        CMD["~180 IPC commands and events<br/>ts-rs generated types"]
        COORD["Playback coordinator<br/>caption, dub and cast sessions"]
        RT["Model runtime, resource governor<br/>AI scheduler"]
    end
    UI <-->|"invoke / emit"| CMD
    CMD --> COORD
    CMD --> RT

    subgraph IMPORT["Import"]
        M3U["nova-m3u"]
        XT["nova-xtream"]
        EPG["nova-epg"]
    end
    subgraph DATA["Data"]
        STORE["nova-storage<br/>SQLite, WAL, FTS5"]
        SEARCH["nova-search<br/>FTS5 + RRF"]
        JOBS["nova-jobs"]
        ENRICH["nova-enrich<br/>TMDB, E5"]
        ART["nova-artwork"]
    end
    subgraph AI["Speech and language"]
        TR["nova-transcribe<br/>whisper.cpp worker"]
        AL["nova-align<br/>Silero VAD, MMS CTC"]
        TL["nova-translate<br/>Opus-MT on ONNX Runtime"]
        ENG["nova-engine<br/>jobs, coverage, retry"]
        DUB["nova-dub<br/>experimental"]
    end
    subgraph MEDIA["Playback and delivery"]
        MPV["nova-mpv-player<br/>libmpv"]
        PROXY["nova-hls-proxy<br/>Axum"]
        MED["nova-media<br/>FFmpeg"]
        CAST["nova-cast<br/>Google Cast"]
    end
    CORE["nova-core<br/>domain types"]

    CMD --> M3U & XT & EPG & STORE & SEARCH & JOBS & ENRICH & ART
    COORD --> MPV & PROXY & CAST & TR & TL & DUB
    RT --> ENG & AL
    TR --> AL
    PROXY --> MED
    DUB --> MED
    STORE --> EPG
    SEARCH --> STORE
    JOBS --> STORE
    M3U & XT & EPG & ENRICH & ART & TR & AL & TL & MED & PROXY & STORE & SEARCH --> CORE

    subgraph UNWIRED["Library-only, not used by the app"]
        CI["nova-catalog-ingest"]
        CR["nova-catalog-reasoner"]
    end
    CI & CR --> STORE
    CI & CR --> CORE
```

**How a film becomes captions.** Opening a title's playback menu warms the speech worker (Nova's
own binary started with `--asr-worker`) and transcribes the opening before Play. FFmpeg extracts
audio windows; the worker runs Silero VAD, Whisper and the MMS aligner and answers over
stdin/stdout ([ADR 0011](docs/adr/0011-resident-asr-worker-process.md)). If a window fails it is
retried one step down (worker with timing, then worker alone, then `whisper-cli`); only a worker
that cannot start falls back for good. Segments land in the profile database, where they feed
captions, translation and dialogue search.

**Where data lives.** One app database plus one SQLite database per profile
(`crates/storage/migrations`: 1 app migration and 49 profile migrations at this revision). Models
are shared by all profiles and can live on an external drive.

The readable tour of processes, data ownership and the intelligence pipeline is the
[architecture overview](docs/architecture/overview.md); accepted decisions are in
[docs/adr](docs/adr/); the long-term target is
[long-term-architecture.md](docs/architecture/long-term-architecture.md).

## Engineering notes

- **Native inference out of process.** whisper.cpp stops its process with `abort()` on a failed
  assertion, and the first Core ML load compiles for 31–38 s. Inside the app either would put
  playback at risk, so Whisper runs in a worker that starts on Metal at once and switches to
  Core ML between decodes ([ADR 0011](docs/adr/0011-resident-asr-worker-process.md)).
- **Word timing that was never computed.** whisper.cpp 1.8's default flash attention silently
  disabled DTW token timestamps; Nova passes `--no-flash-attn`, then adds the VAD + CTC stage. On
  779 LibriSpeech reference words, mean word-start error went 398 ms → 215 ms → 50 ms
  ([evaluation](docs/evaluations/caption-timing-2026-10-13.md)). French and Arabic align, but
  without reference boundaries they are not measured.
- **Cold start.** Prepare-before-Play plus a short first window took the first caption on a cold
  Core ML compile from 32.1 s to 2.1 s (2 minutes of speech, one Mac; same evaluation).
- **A query that re-sorted every channel per row.** On a copy of a real 8,658-channel profile, a
  Live guide page went from 72,838 ms to 1.9 ms and a channel switch from 5,502 ms to 0.4 ms after
  profile migration 0046; a 4,000-channel regression test fails on the old query
  ([status log](docs/nova-implementation-status.md#live-loading-performance--2026-10-12)).
- **Embeddings reused by model and exact text** (migration 0045): an unchanged ~37k-title refresh
  went from about 3 minutes of E5 inference to under a second of SQLite work.
- **Pinned model installs.** Every model file in
  [`models.manifest.json`](apps/desktop/src-tauri/resources/models.manifest.json) is fetched at a
  fixed revision and checked against its size and SHA-256; downloads share one queue and resume
  with HTTP Range.
- **Gapless dub audio (experimental).** AAC segments encoded one at a time each carry encoder
  priming, measured in mpv as a −33 dB dip and a click at every joint, so the dub's HLS audio
  uses PCM in MPEG-TS (SMPTE 302M) instead ([D2 contract](docs/implementation/dub-d2-instant.md)).
- **Startup weight.** Deferred feature loading cut production startup JavaScript from 1,516,457
  to 415,816 bytes; CI enforces the budget
  ([design and performance stack](docs/implementation/design-performance-stack-2026-11.md)).

Numbers are project-reported in the linked documents, measured on the author's Apple Silicon Mac
and one provider. They were not rerun for this README.

## Getting started

> **Requirements:** macOS 14+ on Apple Silicon, [Homebrew](https://brew.sh) and
> [mise](https://mise.jdx.dev). Intel Macs, Windows and Linux are not supported. Nova is alpha
> software; release builds are unsigned and link Homebrew's libmpv, so they run on a Mac set up
> like the one that built them.

```bash
git clone https://github.com/YoussefSah05/nova.git && cd nova

# Native media libraries (playback, audio extraction)
brew install mpv ffmpeg

# Pinned Rust/Node/pnpm/just (mise.toml), packages and Nova's private whisper-cli
bash scripts/bootstrap.sh        # same as: just setup

just dev        # development window with hot reload
just build      # release Nova.app and .dmg
```

Then add a playlist (M3U URL, M3U file or Xtream login) and download the models you want from
**Settings → Models**. Browsing and playback need none. The full walkthrough, with
troubleshooting, is in [Getting started](docs/guides/getting-started.md); `just stack` and
`just doctor` print a read-only inventory of the toolchain.

Other recipes (`just --list`): `just check`, `just lint`, `just typecheck`, `just test`,
`just format`, `just bindings` (regenerate the ts-rs IPC types), `just fixture-provider`
(a synthetic loopback IPTV provider) and `just dev-validation <absolute-dir>` (a debug app
pointed at a synthetic data root, never your real profiles).

## Configuration

Most settings live in the app:

| Setting | Where | Default |
|---|---|---|
| TMDB metadata (your own token) | Settings → Catalog | not set |
| fanart.tv artwork (your own key) | Settings → Catalog | not set |
| Models: download, enable, free memory, external folder | Settings → Models | nothing installed |
| AI dub folder and Hugging Face read token (gated diarization model) | Settings → Models → AI dub | not installed |
| High refresh rate (120 Hz on ProMotion) | Settings → Appearance | on |

Environment variables read by the app:

| Variable | Effect |
|---|---|
| `RUST_LOG` | Log filter (`tracing` `EnvFilter`); output is URL-redacted |
| `NOVA_WHISPER_BIN` | Use this `whisper-cli` instead of the managed one |
| `NOVA_DUB_ROOT` | Development: use this AI-dub environment folder |
| `NOVA_VALIDATION_DIR` | Debug builds only: open a synthetic data root (use `just dev-validation`) |

At build time the `Justfile` sets `SQLX_OFFLINE=true`, so `sqlx` macros read the committed query
cache instead of a live database.

## Repository structure

```
apps/desktop/   Tauri app: React UI (src/) and Rust backend (src-tauri/)
crates/         20 Rust libraries: import, storage, search, playback, speech, translation,
                casting, dubbing, and the unwired catalog-ingest / catalog-reasoner
packages/       Shared UI components and generated TypeScript types
tools/          Benchmarks and harnesses: ai-bench, caption-timing-eval, catalog-eval,
                catalog-scale, dub-bench, dub-offline, iptv-fixture, brand
docs/           Architecture, ADRs, evaluations, guides, status log, showcase
scripts/        Bootstrap, whisper-cli install, stack checks, frontend budget
skills/         Area guides for coding agents
```

## Testing and CI

- **Rust:** `just test-rust` (`cargo test --workspace --locked`). About 1,100 test functions at
  this revision (a static count of `#[test]` and `#[tokio::test]`), including snapshot tests and
  real-client tests against the synthetic loopback provider.
- **Frontend:** `just test-ts` (Vitest, jsdom, Testing Library), 108 test files.
- **CI** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs on pushes to `main` and on
  pull requests: `cargo check`, `clippy -D warnings`, `cargo test` and `rustfmt` on macOS 14 with
  Homebrew mpv; `tsc`, ESLint, Vitest, stack-manifest and evaluation-harness tests, and the
  production frontend build with its size budgets on Ubuntu.
- **Evaluations** with protocols fixed before the run are in [docs/evaluations](docs/evaluations/):
  speech and translation model choice (FLEURS, FLORES-200), caption timing, the dub, and the
  catalog reasoner's model comparison.

## Status

Nova is **0.2.0-alpha**, a solo project in active development. The
[implementation status](docs/nova-implementation-status.md) is the source of truth; this is a
summary at the documented revision.

**Works, exercised on a real ~42k-entry playlist:** import and scheduled refresh; films, shows
and live channel families with TMDB enrichment and the programme guide; native playback with
resume, autoplay and recovery; source captions with word timing; translated captions; hybrid and
dialogue search; the models catalog; AirPlay of films to a TV (seekable VOD HLS) with captions in
the film's own language, checked on the author's TV.

**Built and tested in code, not yet checked on a device or in a full manual run:**
- Google Cast: sender, discovery and controls, tested against a fake receiver; no real Chromecast.
- Translated caption tracks on the TV over AirPlay.
- Whole-title caption jobs (**Prepare captions** on a film page); the manual run on a real film
  is open.
- The NOVA Spatial interface (November 2026): lint, typecheck and tests pass; no provider, device
  or frame-time verification.

**Experimental: AI dub (this branch).** `crates/dub`, a Python worker
(`apps/desktop/src-tauri/resources/dub-worker`) and the app's dub session are wired to the
player's Audio page: windows are dubbed ahead of the playhead and served as an HLS audio track,
with the original audio wherever the dub is not ready. The offline command-line pipeline
(`tools/dub-offline`) was measured on *Tears of Steel*; the in-app dub has **not yet been checked
in the running app**, and installing it into an empty folder (about 5 GB) is unverified. See the
[D2](docs/implementation/dub-d2-instant.md) and [D3](docs/implementation/dub-d3-setup.md)
contracts.

**Not wired into the app:** `nova-catalog-ingest` (encrypted catalog snapshots) and
`nova-catalog-reasoner` (bounded local-LLM catalog matching, evaluated with
[`tools/catalog-eval`](docs/evaluations/catalog-transfer-protocol.md)).

**Known limits:** live channels get captions only on the HEVC AirPlay route; release builds are
unsigned and not notarised; no VoiceOver accessibility pass yet.

## Roadmap

Planned, not built (from [docs/roadmap.md](docs/roadmap.md)):

- Live captions from the live player's audio, with the same timing stage as films
- **Ask Nova** (⌘K): typed, validated intents such as "French films from the 90s"
- "About this title" summaries from a local LLM
- Signed, notarised, self-contained builds; catalog pipeline v2; cross-source episode identity;
  a VoiceOver and keyboard accessibility pass

## Privacy

Nova talks to your playlist provider; to TMDB and fanart.tv only with your own keys; to the
iptv-org channel-logo directory only if you opt in; and to Hugging Face or GitHub when you
download a model. There is no telemetry and no account. See [SECURITY.md](SECURITY.md).

## Documentation

| | |
|---|---|
| [Documentation index](docs/README.md) | Everything, by audience |
| [Use cases](docs/showcase/use-cases.md) | Real workflows with screenshots |
| [Getting started](docs/guides/getting-started.md) · [User guide](docs/guides/user-guide.md) · [FAQ](docs/FAQ.md) | Install, every screen, shortcuts |
| [Architecture overview](docs/architecture/overview.md) · [Performance](docs/architecture/performance.md) | How Nova fits together, and how it is measured |
| [On-device intelligence](docs/features/intelligence.md) | Captions, translation, search and model management |
| [IPC contract](docs/ipc-contract.md) · [Catalog](docs/catalog.md) · [Testing](docs/testing.md) | Current contracts |
| [Brand](docs/brand.md) · [Design contract](DESIGN.md) | The mark and the interface rules |
| [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md) | Working on Nova |

## Acknowledgements

Nova builds on [Tauri](https://tauri.app), [mpv](https://mpv.io),
[whisper.cpp](https://github.com/ggml-org/whisper.cpp), [ONNX Runtime](https://onnxruntime.ai),
[Opus-MT](https://github.com/Helsinki-NLP/Opus-MT),
[MMS forced aligner](https://huggingface.co/MahmoudAshraf/mms-300m-1130-forced-aligner),
[Silero VAD](https://github.com/snakers4/silero-vad),
[multilingual-E5](https://huggingface.co/intfloat/multilingual-e5-small),
[SQLite](https://sqlite.org) and [TMDB](https://www.themoviedb.org). This product uses the TMDB
API but is not endorsed or certified by TMDB.

The demo shows *Tears of Steel* (2012), © Blender Foundation,
[mango.blender.org](https://mango.blender.org), licensed under
[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Catalogue screenshots show titles,
posters and channel names from the author's own playlist; they belong to their owners.

## License

[MIT](LICENSE). Model weights keep their own licences, shown in Settings → Models (Whisper and
multilingual-E5: MIT; Opus-MT: CC-BY-4.0; MMS aligner: CC BY-NC 4.0).

Built by Youssef Sahraoui ([@YoussefSah05](https://github.com/YoussefSah05)).
