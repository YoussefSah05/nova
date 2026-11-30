# Dubbing D3: setup from the models manager and warm-up (contract)

Date: 2026-11-28. Status: in progress on `feat/dub-instant-expressive`.
Builds on [D2](dub-d2-instant.md), whose steps 4–7 (windowed pipeline, dub session, delivery
to the player, audio-menu entry) are built but were never checked in the running app.

## Owner's request

> I want to test it on real files myself — just set it up well with the models manager, which
> has a quick access from the video player, and have the model warm-up etc. like we designed
> the architecture to work.

Owner's decisions (2026-11-28):

- The dub's environment and models live in a folder the owner chooses, remembered by the app;
  for this machine the default is the external Lexar drive, reusing the copy already there.
- The dub UI is built on the Open Geometry controls (main now holds them).

## Architecture this follows

- Models are installed from **Settings → Models**, pinned by revision and size (ADR 0014,
  long-term architecture AI03 "model registry").
- Heavy models run **out of process**; a crash ends the worker, never playback (ADR 0011).
- **Warm-up on intent**, not at launch: the worker starts and loads its models when the user
  signals they are about to use them, and a started dub adopts the warm worker (ADR 0014,
  "prepare and adopt").
- Memory is a budget: a warm worker that is not used is unloaded after an idle period.

## Scope

1. **Where the dub lives** (`dub_setup.rs`):
   - lookup order: `NOVA_DUB_ROOT` (development), then the folder chosen in the app
     (`<app data>/dub-location.json`), then `<app data>/dub`;
   - a chosen folder that is not reachable (drive unplugged) is reported as **unavailable**,
     not "not installed", so the app can say which drive to connect;
   - a folder Nova installed carries `nova-dub.json` (manifest version, what it installed);
     only such a folder can be removed from the app, and removal deletes only what the
     installer put there. A folder that was linked ("use existing folder") is only forgotten.
2. **Manifest** (`resources/dub-worker/manifest.json`): the `uv` release (URL, SHA-256), the
   Python version, the worker lockfile, and every model with repository, revision, files and
   size: OmniVoice (voice), Aya Expanse 8B 4-bit (line fitting), LaBSE (meaning guard),
   pyannote community-1 (diarization, gated), WavLM base plus SV (speaker matching), and the
   Mel-RoFormer separator checkpoint (SHA-256).
3. **Parts** (owner's decision 2026-11-29: install per language). Each manifest model has a
   `part`:
   - `core` (required): `uv`, the worker environment, the separator, pyannote and WavLM;
   - `voice-fr-ar`: OmniVoice; `voice-en`: Qwen3-TTS 1.7B;
   - `fit` (optional): Aya Expanse 8B and LaBSE. Without it, lines are not shortened and keep
     the measured tempo rule.

   A part is installed when its files are complete on disk (sizes per pinned revision; the core
   also needs the environment's Python and the separator files). `dub_languages` offers only
   the languages whose voice is installed; warm-up loads only an installed voice.
4. **Install a part** (through the models queue, below):
   1. the core first: the pinned `uv` into `<root>/bin` (SHA-256 checked), then
      `uv sync --frozen` into `<root>/envs/dub-worker` with uv's caches under `<root>/cache`;
   2. each model of the part at its pinned revision into `<root>/cache/hf`, progress from
      bytes on disk against the manifest sizes; the separator checkpoint for the core;
   3. the worker's `check` operation for that part (imports, files present);
   4. `nova-dub.json` in a folder Nova made.
   - Queuing a voice or line fitting without the core queues the core before it.
   - Cancellable; a cancelled or failed part resumes from what is on disk.
   - pyannote is gated: without a Hugging Face token that accepted its terms the core fails
     with that reason, a link to the model page and a field to paste a read token (stored
     where `hf auth login` stores it); saving it queues the core again.
   - A part can be removed on its own from a folder Nova made; removing the core removes the
     whole install.
5. **Use an existing folder** (`link_dub_folder`): validated with the same `check`; this is
   how the bench copy on the Lexar drive is used without downloading again.
6. **Warm-up** (`prewarm_dub`):
   - triggered when the player's Audio page opens on a film or episode (intent to change
     audio) and the dub is available;
   - starts the worker and loads the separator, the speaker model and the voice;
   - the warm worker is kept by `DubSessions`; `start_dub` adopts it instead of starting a
     new one; unused, it is unloaded and stopped after 5 minutes;
   - never while a dub is running, never for live channels.
7. **Quick access from the player**: the Audio page has an **AI dub** section on films and
   episodes:
   - the installed languages (selecting one starts the dub);
   - not installed: "Set up AI dub"; core missing: "Finish setting up"; no voice yet:
     "Add a voice"; a voice missing: "More languages · Add <voice>"; a part downloading:
     "<part> · N%". Each opens Settings → Models at the AI dub;
   - folder unavailable: says the drive to connect, and opens the same place.
   - The player's top bar shows a downloads chip while any model downloads (or one failed).

## Models catalog (Settings → Models)

The owner reported that models could not be picked one by one, progress was unclear and the
page repeated the same models in two lists. Settings → Models is now one catalog:

- **Groups** by feature: Captions (Whisper, MMS aligner, Silero), Translation (one row per
  Opus-MT direction), AI dub (its folder, then one row per part), Search and catalog (E5).
- **Each row**: name, what it does, size to download or on disk, licence (non-commercial and
  gated marked), where it lives (this Mac, an external library, the dub folder), installed or
  not, loaded in memory with its estimate, and its actions: Download, Cancel, Resume, Retry,
  Remove (confirmed), Free memory, the on/off switch. Measured notes sit under "About".
- **Selection**: pick several, see the total size (and the dub folder's free space), download
  them in one action. Picking a dub voice picks the core.
- **Queue** (`model_downloads.rs`): one model at a time, each with its bytes, speed (smoothed),
  time left and what it is working on; `models:queue` carries the whole queue (state changes
  at once, progress at most four times a second) and `model_download_queue` returns it, so
  any surface opened later shows the same. It runs the existing installers: pinned files
  (resumable with HTTP Range from `<file>.part`), Whisper, the E5 loader (not cancellable),
  dub parts. Installs still run under the model runtime's lock.
- **Indicators outside Settings**: a rail item above Settings and the player's chip, both
  with an arc that closes as the queue completes; both open Settings → Models.

## Gates

- Catalog: models picked and downloaded one by one with their progress; a download cancelled
  and resumed from where it stopped; a model removed; the indicators follow the queue.
- Install: the core and one voice verified end to end into an empty test folder, including
  the gated-model failure and its recovery, and a cancelled part resumed.
- Link: the Lexar copy is accepted; an unplugged drive shows as unavailable and dubbing is
  not offered until it is back.
- Warm-up: the first dub window after opening the Audio page starts measurably sooner than
  from a cold worker (measured); a warm worker stops after 5 idle minutes.
- The D2 gates in the running app: playback never waits; the original plays where the dub is
  not ready; captions keep following the title's own track.
- Owner checks it on real files.
