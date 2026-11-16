//! Captions for a VOD HLS session, as WebVTT subtitle renditions.
//!
//! A receiver that plays the title itself (an AirPlay TV) can't see what the
//! Mac draws over its own player. HLS carries captions as a subtitle
//! rendition: the master playlist names it, and the receiver fetches its
//! segments beside the video's. Each subtitle segment covers the same 4 s as
//! the video segment of the same number.
//!
//! The cues come from a [`CaptionSource`] the app attaches to the session
//! (the stored transcript, written while the title is being transcribed). A
//! receiver asks for subtitle segments ahead of the picture, sometimes ahead
//! of the transcription, and never asks again for a VOD segment. So a
//! segment request waits, up to [`SEGMENT_WAIT`], until its span is
//! transcribed, then serves what there is.

use std::fmt::Write as _;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use nova_media::vod_hls::{segment_count, SEGMENT_SEC};

/// Video timestamps of the VOD HLS segments start 1.4 s after title time 0
/// (ffmpeg's MPEG-TS mux delay, at 90 kHz), also after a seek restart; the
/// subtitles' times are title times.
pub const TIMESTAMP_MAP: &str = "X-TIMESTAMP-MAP=MPEGTS:126000,LOCAL:00:00:00.000";
/// Longest wait for a subtitle segment's span to be transcribed.
pub const SEGMENT_WAIT: Duration = Duration::from_secs(15);
/// How often a waiting segment looks again.
const POLL: Duration = Duration::from_millis(500);

/// One caption line, in title seconds.
#[derive(Debug, Clone, PartialEq)]
pub struct Cue {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

/// The cues overlapping a span, and whether the span is fully transcribed
/// (so no cue can still appear in it).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct CaptionWindow {
    pub cues: Vec<Cue>,
    pub ready: bool,
}

pub type CaptionFuture = Pin<Box<dyn Future<Output = CaptionWindow> + Send>>;

/// Where a caption track's lines come from.
pub trait CaptionSource: Send + Sync {
    /// The cues overlapping `[from_sec, to_sec)`.
    fn window(&self, from_sec: f64, to_sec: f64) -> CaptionFuture;
}

/// A subtitle rendition of a session.
#[derive(Clone)]
pub struct CaptionTrack {
    /// Its name in URLs: ASCII letters, digits and `-` only.
    pub id: String,
    /// What the receiver's menu shows.
    pub name: String,
    /// BCP 47 tag, when known.
    pub language: Option<String>,
    pub source: Arc<dyn CaptionSource>,
}

impl CaptionTrack {
    pub fn valid_id(id: &str) -> bool {
        !id.is_empty()
            && id.len() <= 32
            && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }
}

/// The master playlist: the subtitle renditions, then the video playlist.
/// Renditions are neither default nor auto-selected, so a receiver fetches
/// one only when the sender chooses it.
pub fn master(tracks: &[CaptionTrack], video_uri: &str, bandwidth: u32) -> String {
    let mut out = String::from("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-INDEPENDENT-SEGMENTS\n");
    for track in tracks {
        let _ = write!(
            out,
            "#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"subs\",NAME=\"{}\",",
            quoted(&track.name)
        );
        if let Some(language) = &track.language {
            let _ = write!(out, "LANGUAGE=\"{}\",", quoted(language));
        }
        let _ = writeln!(
            out,
            "DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI=\"subs/{}.m3u8\"",
            track.id
        );
    }
    // H.264 High (level 4.2 covers every 1080p rate) and AAC-LC.
    let _ = write!(
        out,
        "#EXT-X-STREAM-INF:BANDWIDTH={bandwidth},CODECS=\"avc1.64002a,mp4a.40.2\""
    );
    if !tracks.is_empty() {
        out.push_str(",SUBTITLES=\"subs\"");
    }
    let _ = writeln!(out, "\n{video_uri}");
    out
}

/// A track's subtitle playlist: the video's segment plan, in WebVTT.
pub fn subtitle_playlist(duration_sec: f64, track_id: &str) -> String {
    nova_media::vod_hls::playlist(duration_sec, |n| format!("{track_id}/{n}.vtt"))
}

/// Segment `n`'s span in title seconds, or `None` past the end.
pub fn segment_span(duration_sec: f64, n: u32) -> Option<(f64, f64)> {
    if n >= segment_count(duration_sec) {
        return None;
    }
    let from = f64::from(n) * SEGMENT_SEC;
    Some((from, (from + SEGMENT_SEC).min(duration_sec)))
}

/// A WebVTT segment. A cue crossing a segment boundary is in both segments
/// with the same times, as HLS asks; the receiver shows it once.
pub fn vtt(cues: &[Cue]) -> String {
    let mut out = format!("WEBVTT\n{TIMESTAMP_MAP}\n");
    for cue in cues {
        let text = cue_text(&cue.text);
        if text.is_empty()
            || cue.end_sec.partial_cmp(&cue.start_sec) != Some(std::cmp::Ordering::Greater)
            || cue.start_sec < 0.0
        {
            continue;
        }
        let _ = write!(
            out,
            "\n{} --> {}\n{text}\n",
            timestamp(cue.start_sec),
            timestamp(cue.end_sec)
        );
    }
    out
}

/// Segment `n`'s cues, waiting (up to `wait`) for its span to be
/// transcribed. Serves what there is once the wait is over.
pub async fn segment_cues(
    source: &dyn CaptionSource,
    span: (f64, f64),
    wait: Duration,
) -> CaptionWindow {
    let deadline = tokio::time::Instant::now() + wait;
    loop {
        let window = source.window(span.0, span.1).await;
        if window.ready || tokio::time::Instant::now() + POLL > deadline {
            return window;
        }
        tokio::time::sleep(POLL).await;
    }
}

/// `hh:mm:ss.mmm`.
fn timestamp(sec: f64) -> String {
    let ms = (sec.max(0.0) * 1000.0).round() as u64;
    format!(
        "{:02}:{:02}:{:02}.{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

/// Cue text WebVTT can carry: no blank line (it would end the cue), no
/// arrow, markup characters escaped.
fn cue_text(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| {
            line.replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// A value safe inside a quoted playlist attribute.
fn quoted(value: &str) -> String {
    value
        .chars()
        .filter(|c| *c != '"' && *c != '\n' && *c != '\r')
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn cue(start: f64, end: f64, text: &str) -> Cue {
        Cue {
            start_sec: start,
            end_sec: end,
            text: text.into(),
        }
    }

    struct Scripted {
        /// Calls after which the window is ready.
        ready_after: usize,
        calls: AtomicUsize,
    }

    impl CaptionSource for Scripted {
        fn window(&self, from: f64, _to: f64) -> CaptionFuture {
            let call = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
            let ready = call >= self.ready_after;
            Box::pin(async move {
                CaptionWindow {
                    cues: vec![cue(from, from + 1.0, &format!("call {call}"))],
                    ready,
                }
            })
        }
    }

    fn track(id: &str, language: Option<&str>) -> CaptionTrack {
        CaptionTrack {
            id: id.into(),
            name: "Captions \"auto\"".into(),
            language: language.map(Into::into),
            source: Arc::new(Scripted {
                ready_after: 1,
                calls: AtomicUsize::new(0),
            }),
        }
    }

    #[test]
    fn the_master_names_each_rendition_without_choosing_one() {
        let out = master(&[track("source", Some("fr"))], "vod.m3u8", 8_192_000);
        assert!(out.contains(
            "#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID=\"subs\",NAME=\"Captions auto\",LANGUAGE=\"fr\",\
             DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI=\"subs/source.m3u8\"\n"
        ));
        assert!(out.contains(
            "#EXT-X-STREAM-INF:BANDWIDTH=8192000,CODECS=\"avc1.64002a,mp4a.40.2\",SUBTITLES=\"subs\"\nvod.m3u8\n"
        ));
        // No tracks: the video alone.
        let bare = master(&[], "vod.m3u8", 1);
        assert!(!bare.contains("SUBTITLES"));
        assert!(bare.ends_with("CODECS=\"avc1.64002a,mp4a.40.2\"\nvod.m3u8\n"));
    }

    #[test]
    fn the_subtitle_playlist_follows_the_video_segments() {
        let out = subtitle_playlist(10.0, "source");
        assert!(out.contains("#EXTINF:4.000,\nsource/0.vtt\n"));
        assert!(out.contains("#EXTINF:2.000,\nsource/2.vtt\n"));
        assert!(out.ends_with("#EXT-X-ENDLIST\n"));
        assert_eq!(segment_span(10.0, 2), Some((8.0, 10.0)));
        assert_eq!(segment_span(10.0, 3), None);
    }

    #[test]
    fn a_segment_carries_the_timestamp_map_and_safe_cues() {
        let out = vtt(&[
            cue(3.5, 5.25, "Bonjour <b> & \"toi\""),
            cue(3661.0, 3662.0, "ligne un\n\n ligne --> deux"),
            cue(7.0, 7.0, "empty span"),
            cue(8.0, 9.0, "   "),
        ]);
        assert_eq!(
            out,
            "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:126000,LOCAL:00:00:00.000\n\
             \n00:00:03.500 --> 00:00:05.250\nBonjour &lt;b&gt; &amp; \"toi\"\n\
             \n01:01:01.000 --> 01:01:02.000\nligne un\nligne --&gt; deux\n"
        );
        assert_eq!(vtt(&[]), format!("WEBVTT\n{TIMESTAMP_MAP}\n"));
    }

    #[test]
    fn track_ids_are_url_safe() {
        assert!(CaptionTrack::valid_id("source"));
        assert!(CaptionTrack::valid_id("fr-to-en"));
        assert!(!CaptionTrack::valid_id("../x"));
        assert!(!CaptionTrack::valid_id(""));
    }

    #[tokio::test(start_paused = true)]
    async fn a_segment_waits_for_its_span_then_serves_what_there_is() {
        let soon = Scripted {
            ready_after: 3,
            calls: AtomicUsize::new(0),
        };
        let window = segment_cues(&soon, (4.0, 8.0), SEGMENT_WAIT).await;
        assert!(window.ready);
        assert_eq!(window.cues[0].text, "call 3");

        let never = Scripted {
            ready_after: usize::MAX,
            calls: AtomicUsize::new(0),
        };
        let started = tokio::time::Instant::now();
        let window = segment_cues(&never, (4.0, 8.0), SEGMENT_WAIT).await;
        assert!(!window.ready);
        assert!(!window.cues.is_empty(), "what there is is served");
        assert!(started.elapsed() <= SEGMENT_WAIT);
        assert!(started.elapsed() >= SEGMENT_WAIT - POLL);
    }
}
