//! Loudness matching and the dub mix.
//!
//! Each dubbed line is set to the loudness of the original line on the dialogue
//! stem (BS.1770 via `ebur128`), so the dub sits where the actor sat. The mix is
//! the background stem, plus the dialogue stem ducked out wherever a line is
//! dubbed (efforts, breaths and crowd outside the lines stay), plus the lines.

use ebur128::{EbuR128, Mode};
use nova_media::pcm::Pcm;

use crate::speakers::Turn;

/// Line gains are clamped to this many dB either way.
pub const MAX_GAIN_DB: f64 = 12.0;
/// Fade in and out of each placed line.
pub const LINE_FADE_SEC: f64 = 0.02;
/// The dialogue stem is ducked from this long before a dubbed line to this long
/// after it, with ramps of [`DUCK_RAMP_SEC`].
pub const DUCK_MARGIN_SEC: f64 = 0.12;
pub const DUCK_RAMP_SEC: f64 = 0.06;
/// Quieter than this, a clip has no measurable loudness.
const SILENT_LUFS: f64 = -70.0;

/// Integrated loudness (LUFS) of interleaved `samples`, or `None` when it is too
/// short (under one 400 ms block) or silent.
pub fn loudness(samples: &[f32], rate: u32, channels: u16) -> Option<f64> {
    let mut meter = EbuR128::new(channels as u32, rate, Mode::I).ok()?;
    meter.add_frames_f32(samples).ok()?;
    let lufs = meter.loudness_global().ok()?;
    (lufs.is_finite() && lufs > SILENT_LUFS).then_some(lufs)
}

/// Loudness of mono `samples` as they will sound on both channels.
pub fn loudness_dual_mono(samples: &[f32], rate: u32) -> Option<f64> {
    let stereo: Vec<f32> = samples.iter().flat_map(|s| [*s, *s]).collect();
    loudness(&stereo, rate, 2)
}

/// The gain that brings a dub at `dub_lufs` to `target_lufs`, clamped.
pub fn gain_db(target_lufs: f64, dub_lufs: f64) -> f64 {
    (target_lufs - dub_lufs).clamp(-MAX_GAIN_DB, MAX_GAIN_DB)
}

/// Where the original dialogue is ducked: each dubbed span, plus every speech
/// turn that overlaps one (so speech running past a line's edges is replaced,
/// not heard in English under the dub), less the spans of lines kept in the
/// original on purpose. Speech that touches no dubbed line stays as it is.
pub fn duck_spans(dubbed: &[(f64, f64)], kept: &[(f64, f64)], turns: &[Turn]) -> Vec<(f64, f64)> {
    let mut spans = dubbed.to_vec();
    for turn in turns {
        let touches = dubbed
            .iter()
            .any(|&(start, end)| turn.start < end && start < turn.end);
        if !touches {
            continue;
        }
        let mut pieces = vec![(turn.start, turn.end)];
        for &(keep_start, keep_end) in kept {
            pieces = pieces
                .into_iter()
                .flat_map(|(start, end)| {
                    if keep_end <= start || end <= keep_start {
                        vec![(start, end)]
                    } else {
                        [(start, keep_start), (keep_end, end)]
                            .into_iter()
                            .filter(|(a, b)| b > a)
                            .collect()
                    }
                })
                .collect();
        }
        spans.extend(pieces);
    }
    spans
}

/// The dialogue stem's gain over `frames` frames: 1 outside dubbed spans, 0
/// inside them (widened by the margin), with linear ramps.
pub fn duck_envelope(frames: usize, rate: u32, spans: &[(f64, f64)]) -> Vec<f32> {
    let mut envelope = vec![1.0f32; frames];
    let ramp = (DUCK_RAMP_SEC * rate as f64).max(1.0);
    for &(start, end) in spans {
        let low = ((start - DUCK_MARGIN_SEC).max(0.0) * rate as f64) as isize;
        let high = ((end + DUCK_MARGIN_SEC) * rate as f64) as isize;
        let first = (low - ramp as isize).max(0) as usize;
        let last = ((high + ramp as isize).max(0) as usize).min(frames);
        for (i, gain) in envelope.iter_mut().enumerate().take(last).skip(first) {
            let i = i as isize;
            let value = if i < low {
                (low - i) as f64 / ramp
            } else if i > high {
                (i - high) as f64 / ramp
            } else {
                0.0
            };
            *gain = gain.min(value.clamp(0.0, 1.0) as f32);
        }
    }
    envelope
}

/// One line to place: mono samples at the mix rate, its start and gain.
pub struct Placement<'a> {
    pub start_sec: f64,
    pub samples: &'a [f32],
    pub gain_db: f64,
}

/// `background + dialogue × envelope + Σ lines`, all at the same rate and channel
/// count as `background`. Lines are faded in and out and copied to every channel;
/// a line running past the end is cut there.
pub fn mix(background: &Pcm, dialogue: &Pcm, envelope: &[f32], lines: &[Placement]) -> Pcm {
    let channels = background.channels as usize;
    let mut out = background.clone();
    for (frame, gain) in envelope.iter().enumerate() {
        for c in 0..channels {
            let i = frame * channels + c;
            if let (Some(o), Some(d)) = (out.samples.get_mut(i), dialogue.samples.get(i)) {
                *o += d * gain;
            }
        }
    }
    let fade = ((LINE_FADE_SEC * background.rate as f64) as usize).max(1);
    for line in lines {
        let gain = 10f64.powf(line.gain_db / 20.0) as f32;
        let offset = (line.start_sec.max(0.0) * background.rate as f64) as usize;
        let n = line.samples.len();
        for (k, sample) in line.samples.iter().enumerate() {
            let edge = k.min(n - 1 - k);
            let shape = if edge < fade {
                edge as f32 / fade as f32
            } else {
                1.0
            };
            let value = sample * gain * shape;
            for c in 0..channels {
                if let Some(o) = out.samples.get_mut((offset + k) * channels + c) {
                    *o += value;
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(rate: u32, seconds: f64, amplitude: f32) -> Vec<f32> {
        (0..(rate as f64 * seconds) as usize)
            .map(|i| amplitude * (i as f32 * 1000.0 * std::f32::consts::TAU / rate as f32).sin())
            .collect()
    }

    #[test]
    fn halving_amplitude_lowers_loudness_by_six_db() {
        let rate = 48_000;
        let loud = loudness_dual_mono(&sine(rate, 2.0, 0.5), rate).unwrap();
        let quiet = loudness_dual_mono(&sine(rate, 2.0, 0.25), rate).unwrap();
        assert!((loud - quiet - 6.02).abs() < 0.05, "{loud} vs {quiet}");
        // A full-scale 1 kHz sine on both channels of a stereo pair: about -0.0 LUFS
        // (BS.1770's 1 kHz reference on one channel reads -3.01).
        let full = loudness_dual_mono(&sine(rate, 2.0, 1.0), rate).unwrap();
        assert!((full - 0.0).abs() < 0.1, "{full}");
        let mono = loudness(&sine(rate, 2.0, 1.0), rate, 1).unwrap();
        assert!((mono + 3.01).abs() < 0.1, "{mono}");
    }

    #[test]
    fn short_or_silent_clips_have_no_loudness() {
        assert!(loudness_dual_mono(&sine(48_000, 0.2, 0.5), 48_000).is_none());
        assert!(loudness_dual_mono(&vec![0.0; 96_000], 48_000).is_none());
    }

    #[test]
    fn gains_are_clamped() {
        assert_eq!(gain_db(-20.0, -26.0), 6.0);
        assert_eq!(gain_db(-10.0, -40.0), MAX_GAIN_DB);
        assert_eq!(gain_db(-40.0, -10.0), -MAX_GAIN_DB);
    }

    #[test]
    fn the_dialogue_is_ducked_inside_lines_with_ramps() {
        let rate = 100;
        let envelope = duck_envelope(400, rate, &[(1.0, 2.0)]);
        // Silent from 0.88 s to 2.12 s (margin 0.12 s), ramps of 6 frames.
        assert_eq!(envelope[0], 1.0);
        assert_eq!(envelope[81], 1.0);
        assert!(envelope[85] > 0.0 && envelope[85] < 1.0);
        assert_eq!(envelope[88], 0.0);
        assert_eq!(envelope[212], 0.0);
        assert!(envelope[215] > 0.0 && envelope[215] < 1.0);
        assert_eq!(envelope[219], 1.0);
        assert_eq!(envelope[399], 1.0);
    }

    fn turn(start: f64, end: f64) -> Turn {
        Turn {
            start,
            end,
            label: "A".into(),
        }
    }

    #[test]
    fn whole_turns_around_dubbed_lines_are_ducked_except_kept_lines() {
        let turns = [turn(0.0, 5.0), turn(10.0, 12.0), turn(20.0, 30.0)];
        let spans = duck_spans(&[(1.0, 3.0), (21.0, 22.0)], &[(25.0, 26.0)], &turns);
        // The dubbed spans, the first turn whole, the third without the kept line;
        // the second turn touches no dubbed line and stays.
        assert_eq!(
            spans,
            vec![
                (1.0, 3.0),
                (21.0, 22.0),
                (0.0, 5.0),
                (20.0, 25.0),
                (26.0, 30.0)
            ]
        );
        assert_eq!(duck_spans(&[], &[], &turns), vec![]);
    }

    #[test]
    fn lines_add_to_every_channel_with_gain_and_fades() {
        let rate = 1000;
        let background = Pcm::silent(rate, 2, 1000);
        let dialogue = Pcm {
            samples: vec![0.5; 2000],
            rate,
            channels: 2,
        };
        let envelope = duck_envelope(1000, rate, &[(0.5, 0.6)]);
        let line = vec![0.25f32; 100];
        let out = mix(
            &background,
            &dialogue,
            &envelope,
            &[Placement {
                start_sec: 0.5,
                samples: &line,
                gain_db: 6.0206,
            }],
        );
        // Outside the duck: the dialogue stem passes through.
        assert_eq!(out.samples[0], 0.5);
        // Mid-line: dialogue ducked away, line doubled by +6 dB, on both channels.
        let mid = 550 * 2;
        assert!((out.samples[mid] - 0.5).abs() < 1e-3);
        assert!((out.samples[mid + 1] - 0.5).abs() < 1e-3);
        // The first sample of the line is faded in from zero.
        assert_eq!(out.samples[500 * 2], 0.0);
    }
}
