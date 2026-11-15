# Production-grade captions — evaluation, 2026-11-14

What it took to move Nova's captions toward production apps on latency, completeness and subtitle
form, measured with `tools/ai-bench` on an M3 Pro (18 GB). Model: whisper.cpp large-v3-turbo
q5_0 with the Core ML encoder. VAD: the installed Silero v5.

## Data and method

- **Streaming (live path, `StreamingSession`):** FLEURS test (CC BY 4.0) en_us / fr_fr / ar_eg,
  six streams of about 90–110 s per language, built by joining utterances with pauses.
  1 s step on a virtual clock that advances by the real decode time. WER is measured over the
  whole stream. Lag is measured per word and per utterance: commit time minus the spoken end in
  the reference timeline.
- **VOD (`caption_session.rs` windowed path):** the same FLEURS audio joined into three 300 s
  programmes per language. Pauses cycle through 0.4 / 1.5 / 0.4 / 6.0 s, so window boundaries
  and long pauses both occur. The bench replays the app's loop: 27 s windows, 3 s lead-in,
  60-character whisper segments, a 1.5 s trailing guard, end-based stitch, and a reading pad.
  Cue figures follow the Netflix Timed Text Style Guide: lines over 42 characters, cues over
  17 characters per second, cue durations outside 0.83–7 s. A "phantom cue" is a cue with less
  than 0.2 s of VAD speech under it.
- Decoding is greedy unless a row says beam 5. "DTW" means token times from the turbo alignment
  heads, which is how the app's ASR worker decodes.

```text
cd tools/ai-bench && CARGO_TARGET_DIR=target-coreml cargo build --release --features coreml
B=/path/to/bench; VAD=".../models/vad/silero-vad-v5/onnx/model.onnx"
./target-coreml/release/nova-ai-bench asr --name dtw-endpoint-0.5 --model $B/models/whisper/ggml-large-v3-turbo-q5_0.bin \
    --data $B/asr/fleurs --langs en_us,fr_fr,ar_eg --step 1.0 --dtw --endpoint-vad "$VAD" --endpoint-silence 0.5 --out out.json
./target-coreml/release/nova-ai-bench vod --name full --model ... --data $B/asr/fleurs --langs en_us,fr_fr,ar_eg \
    --vad "$VAD" --dtw --resegment --speech-advance --repetition-filter --silence-cut --beam 5 --out vod.json
```

Set `NOVA_BENCH_TRACE=1` to print every window (VOD) and every step (streaming) to stderr.

## 1. A VAD that went deaf on long audio (bug, fixed)

When `Vad::probabilities` scored a whole programme in one call, Silero's recurrent state drifted
and eventually collapsed. On a 300 s English programme it heard 6–14 s of speech per 27 s window
and **none after about 216 s**. Scoring the same windows from a fresh state found 16–20 s each.

`VadStream` (`crates/align/src/vad.rs`) now zeroes the recurrent state and the context after
about 1 s (31 frames) of continuous non-speech. That does nothing to a healthy state, and a
collapsed state reads as silence, so it recovers within a second. After the fix, continuous and
fresh scoring agree in every window (12–21 s of speech per window).

The bug was already on `main`: the app's caption timing stage and VOD coverage used the same
code. Every bench run before the fix that used the VAD was discarded.

## 2. VOD: speech the windows never read

When Whisper stopped decoding early in a window (typically after a long pause), the old loop
marked the whole window as covered, and the speech it skipped never reached the captions. The
trace of one English programme shows a window at 69 s whose decode ended at 76.3 s, while
coverage jumped to 96.3 s. **`nova_align::coverage::speech_aware_advance`** stops coverage
before VAD speech that the transcript does not cover, so the next window reads it. A window that
kept nothing over VAD speech (singing, music, crowd noise) still advances in full, because
re-reading it in small steps would only decode the same audio again. After review, the numbers
below were re-measured with that rule and came out unchanged.

| VOD, WER en / fr / ar | Whisper token times | DTW times (app) |
|---|---|---|
| Baseline (the app before this work) | 0.238 / 0.129 / 0.181 | 0.162 / 0.089 / 0.119 |
| + speech-aware advance | 0.170 / 0.129 / 0.181 | — |
| + re-segmentation (cue rules) | 0.170 / 0.129 / 0.181 | **0.100 / 0.091 / 0.117** |
| + repetition filter + silence-aligned cut + beam 5 | 0.171 / 0.124 / 0.177 | crashed (§6) |

The offline (single-decode) WER on the same utterances is 0.065 / 0.075 / 0.075.

## 3. VOD: cue form

`nova_align::cues::resegment` re-cuts Whisper segments to at most 2 × 42 characters and 7 s,
breaking at sentence ends, then clauses, then pauses. It never breaks after an article,
preposition or conjunction, using lists for en / fr / ar. `break_lines` (Rust, for VTT) and
`breakCaptionLines` (TypeScript, for the overlay) place the line break the same way.

| VOD cue figures (greedy, token times) | Baseline | Re-segmented |
|---|---|---|
| Lines over 42 characters | 72–96% | ≤ 0.3% |
| Cues over 7 s | 11–46% | 0–3% |
| Cues over 2 lines | — | 0% |

Phantom cues per hour rose from 19 / 12 / 0 to 62 / 55 / 24 with Whisper token times, which
looked like a regression. With DTW times, re-segmentation plus speech advance *lowers* them,
from 16 / 39 / 0 to 8 / 31 / 0. So the rise came from the bench's rough token times landing cues
on pauses. The app also runs the CTC aligner, so its timing is tighter still.
Reading speed (cues over 17 characters per second) is 39% / 59% / 1% with DTW times. FLEURS is
fast read speech and Nova transcribes verbatim, whereas production subtitles condense text. This
is not addressed here.

## 4. Streaming: end-of-speech commit

LocalAgreement-2 commits a word once two consecutive decodes agree on it. At a 1 s step that
puts committed lag at about 5 s for the median utterance and 8–12 s at p95. The end-of-speech
commit (whisper_streaming's VAD controller) finalises an utterance once the VAD has heard
0.5 s of silence after it and the hypothesis reaches its end. The buffer is then dropped up to
that end. A VAD gate skips decodes of buffers with under 0.15 s of speech, because Whisper writes
text for silence.

| Streaming, en / fr / ar | WER | Utterance commit lag p50 | p95 |
|---|---|---|---|
| LocalAgreement-2 (shipped) | 0.084 / 0.094 / 0.190 | 5.0 / 5.5 / 5.1 s | 8.0 / 8.1 / 11.8 s |
| + endpoint 0.3 s + gate | 0.111 / 0.101 / 0.135 | 1.9 / 2.5 / 1.8 s | 6.8 / 8.7 / 5.4 s |
| + endpoint 0.5 s + gate | 0.094 / 0.089 / 0.131 | 2.1 / 2.4 / 2.1 s | 6.3 / 7.7 / 5.5 s |
| + DTW times (the app's decode) | 0.096 / 0.173* / 0.129 | 2.1 / 2.1 / 2.0 s | 4.9 / 3.1 / 2.6 s |
| **+ stale-overlap guard, run 1** | 0.102 / **0.083** / **0.131** | 1.9 / 2.1 / 1.9 s | 4.9 / **2.8** / **2.6** s |
| **+ stale-overlap guard, run 2** | 0.095 / **0.079** / **0.131** | 1.9 / 2.1 / 1.9 s | 4.3 / **2.7** / **2.6** s |

Against the targets (p95 ≤ 3.5 s, WER no more than 5% worse, relative): **French and Arabic
pass both**, and their WER is lower than the baseline's. **English misses both**: p95 is
4.3–4.9 s, and WER is 13–21% worse relative. An utterance committed on one pass keeps errors
that a second agreeing decode would have corrected, and English's long utterances also keep its
p95 up. Averaged over the three languages, WER goes from 0.123 to 0.102. With the guard, no
stream repeated text in either run.

\* One of six French streams fell into a repetition loop (218 reference words, 360 hypothesis
words). A rerun of the same configuration gave French 0.096, with p95 2.99 s.

**The loop.** The overlap strip compares the committed words still in the buffer with the head
of the new hypothesis. Once one duplicate slipped through, that tail no longer matched what
Whisper heard, nothing was stripped, and every decode committed the buffer again. The guard
(`LocalAgreement::step`, `STALE_SLACK_SEC`) applies only when the text strip finds nothing while
committed words remain in the buffer. It then drops the leading words that end no later than the
committed text. It is not applied otherwise, because pure timestamp filtering once dropped real
words (the "heavy on the main road" regression test).

## 5. Rejected: AlignAtt on DTW times

AlignAtt (Papi et al. 2023; SimulStreaming) commits a token once the decoder's cross-attention
for it is not on the last frames of the audio. It reports 0.5–2.1 s word latency, compute time
excluded. whisper.cpp does not expose per-step cross-attention. It uses the alignment heads only
after decoding, for DTW. The closest approximation was tried: commit a word in one pass once the
next word's DTW time is at least G seconds before the end of the audio.

| DTW + endpoint 0.5 s, WER en / fr / ar | |
|---|---|
| no guard | 0.096 / 0.173 / 0.129 |
| G = 1.0 s | 0.344 / 0.798 / 0.136 |
| G = 0.5 s | 0.711 / 0.615 / 0.415 |

Post-hoc DTW times at the buffer edge are not stable enough to commit on, so this is rejected.
Real AlignAtt needs whisper.cpp changes that expose cross-attention during decoding. That
remains the lever for the last seconds of English p95.

## 6. Beam search with DTW aborts whisper.cpp

`vod --dtw --beam 5` aborted the process: `WHISPER_ASSERT ... filter_width < a->ne[2]`
(whisper.cpp in whisper-rs-sys 0.15). After each decoding pass, DTW runs a 7-wide median filter
over the pass's audio tokens, and the pass covers `min(seek_delta, seek_end - seek)` frames. A
pass that advances under 16 frames (0.16 s) leaves fewer audio tokens than the filter is wide,
and whisper.cpp asserts. Beam search produced such a pass. Nothing restricts the condition to
beam search, so a greedy decode can reach it too. In the app it would end the ASR worker process,
and the restart and fallback ladder (`caption_session::Engine`) then retries the window. The
worker's crash isolation (ADR 0011) is therefore load-bearing. A fix belongs in whisper.cpp:
skip DTW for a pass shorter than the filter.

## Decisions

- **VAD state reset:** shipped (`VadStream`), affecting every VAD consumer.
- **VOD:** speech-aware advance and re-segmentation shipped in `caption_session.rs`, with line
  breaking for VTT and the overlay. Decoding stays greedy. Beam 5 with token times gave mixed
  results (en 0.171 vs 0.170, fr 0.124 vs 0.129, ar 0.177 vs 0.181), and with DTW it aborts
  whisper.cpp (§6). The repetition filter and silence-aligned cut were not separable from beam
  in a clean DTW run, so they are not shipped either.
- **Live:** `StreamingSession` gains the VAD gate and the stale-overlap guard, and
  `WhisperStreamingEngine::with_vad` gives every session the end-of-speech commit and the gate.
  No player audio feeds `StreamingSession` yet (ADR 0012, playback audio tap). When that lands,
  the session's runtime should take a lease on the VAD model, as `caption_session::timing_models`
  does, and call `with_vad`.
