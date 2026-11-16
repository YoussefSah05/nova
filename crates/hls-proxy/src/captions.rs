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
/// The live remux's fMP4 media time is stream time (verified on the TV with
/// a synthetic live stream), and cue times are on that timeline.
pub const LIVE_TIMESTAMP_MAP: &str = "X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000";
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
    /// How the receiver draws the cues, if set.
    pub style: Option<CueStyle>,
}

/// A WebVTT `::cue` style. The user's TV (verified 2026-11-16) applies a
/// `STYLE` block's colours, but not its font size or a cue's position.
#[derive(Debug, Clone, PartialEq)]
pub struct CueStyle {
    /// CSS colour of the text.
    pub color: String,
    /// CSS colour of the box behind it (`transparent` for none).
    pub background: String,
    /// CSS `text-shadow` for text without a box, where the receiver draws it.
    pub shadow: Option<String>,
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
    // No CODECS: a title without the chosen audio stream has no AAC, and a
    // receiver may refuse a variant whose declared codecs don't match.
    let _ = write!(out, "#EXT-X-STREAM-INF:BANDWIDTH={bandwidth}");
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
pub fn vtt(cues: &[Cue], style: Option<&CueStyle>, timestamp_map: &str) -> String {
    let mut out = format!("WEBVTT\n{timestamp_map}\n");
    if let Some(style) = style {
        let _ = write!(
            out,
            "\nSTYLE\n::cue {{\n  color: {};\n  background-color: {};\n",
            css_value(&style.color),
            css_value(&style.background)
        );
        if let Some(shadow) = &style.shadow {
            let _ = writeln!(out, "  text-shadow: {};", css_value(shadow));
        }
        out.push_str("}\n");
    }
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

// -- Live channels ----------------------------------------------------------
//
// A live channel on the TV is the local remux's growing fMP4 playlist. Its
// subtitle rendition mirrors that playlist segment for segment. The TV asks
// for subtitle segment N as soon as video segment N is listed and never
// again, so while captions are on the playlist is held back behind the live
// edge, long enough for N's speech to be transcribed by then.

/// Longest wait for a live subtitle segment: the hold-back should already
/// have covered the transcription, and a live picture can't wait long.
pub const LIVE_SEGMENT_WAIT: Duration = Duration::from_secs(4);
/// A live subtitle segment also carries cues this close outside its span:
/// segment times count from the playlist's start, not from the stream's
/// first timestamp (about a second later). A cue in two segments is shown
/// once.
const LIVE_SPAN_MARGIN: f64 = 1.5;

/// One segment of the live remux playlist.
#[derive(Debug, Clone, PartialEq)]
pub struct LiveSegment {
    /// The number in its file name (`seg_00012.m4s` is 12).
    pub index: u32,
    pub duration: f64,
    /// Seconds from the playlist's first segment.
    pub start: f64,
    /// Its `#EXTINF` line and URI line, as listed.
    lines: [String; 2],
}

/// The live remux playlist: its header lines and segments.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct LivePlaylist {
    header: Vec<String>,
    pub segments: Vec<LiveSegment>,
}

impl LivePlaylist {
    pub fn parse(text: &str) -> Self {
        let mut playlist = Self::default();
        let mut start = 0.0;
        let mut pending: Option<(f64, String)> = None;
        for line in text.lines() {
            let line = line.trim_end();
            if let Some(rest) = line.strip_prefix("#EXTINF:") {
                let duration = rest
                    .split(',')
                    .next()
                    .and_then(|d| d.trim().parse::<f64>().ok())
                    .unwrap_or(0.0);
                pending = Some((duration, line.to_string()));
            } else if line.is_empty() {
                continue;
            } else if line.starts_with('#') {
                if pending.is_none() && playlist.segments.is_empty() {
                    playlist.header.push(line.to_string());
                }
            } else if let Some((duration, extinf)) = pending.take() {
                let Some(index) = segment_index(line) else {
                    continue;
                };
                playlist.segments.push(LiveSegment {
                    index,
                    duration,
                    start,
                    lines: [extinf, line.to_string()],
                });
                start += duration;
            }
        }
        playlist
    }

    /// How many segments to list with the TV `hold_sec` behind the newest,
    /// never fewer than `listed` (what the TV has already seen: the list
    /// pauses rather than shrinks).
    pub fn held_count(&self, hold_sec: f64, listed: usize) -> usize {
        let end = self.segments.last().map_or(0.0, |s| s.start + s.duration);
        let held = self
            .segments
            .iter()
            .take_while(|s| s.start + s.duration <= end - hold_sec + 1e-6)
            .count();
        held.max(listed).min(self.segments.len())
    }

    /// The playlist with its first `count` segments.
    pub fn render(&self, count: usize) -> String {
        let mut out = self.header.join("\n");
        out.push('\n');
        for segment in self.segments.iter().take(count) {
            out.push_str(&segment.lines[0]);
            out.push('\n');
            out.push_str(&segment.lines[1]);
            out.push('\n');
        }
        out
    }

    /// A subtitle rendition's playlist for the first `count` segments.
    pub fn subtitles(&self, count: usize, track_id: &str) -> String {
        let target = self
            .segments
            .iter()
            .map(|s| s.duration.ceil() as u64)
            .max()
            .unwrap_or(1)
            .max(1);
        let sequence = self
            .header
            .iter()
            .find_map(|l| l.strip_prefix("#EXT-X-MEDIA-SEQUENCE:"))
            .unwrap_or("0");
        let mut out = format!(
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:{target}\n#EXT-X-MEDIA-SEQUENCE:{sequence}\n"
        );
        for segment in self.segments.iter().take(count) {
            let _ = write!(
                out,
                "#EXTINF:{:.3},\n{track_id}/{}.vtt\n",
                segment.duration, segment.index
            );
        }
        out
    }

    /// The span live subtitle segment `index` covers, with its margin.
    pub fn span(&self, index: u32) -> Option<(f64, f64)> {
        let segment = self.segments.iter().find(|s| s.index == index)?;
        Some((
            (segment.start - LIVE_SPAN_MARGIN).max(0.0),
            segment.start + segment.duration + LIVE_SPAN_MARGIN,
        ))
    }
}

/// The number in a remux segment's file name.
fn segment_index(uri: &str) -> Option<u32> {
    let name = uri.rsplit('/').next()?;
    name.strip_prefix("seg_")?
        .strip_suffix(".m4s")?
        .parse()
        .ok()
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

/// A value that can't end the declaration or the block (no `;`, braces,
/// blank lines or `-->`).
fn css_value(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || " #(),.%-".contains(*c))
        .collect::<String>()
        .replace("--", "-")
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
                    style: None,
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
        assert!(out.contains("#EXT-X-STREAM-INF:BANDWIDTH=8192000,SUBTITLES=\"subs\"\nvod.m3u8\n"));
        // No tracks: the video alone.
        let bare = master(&[], "vod.m3u8", 1);
        assert!(!bare.contains("SUBTITLES"));
        assert!(bare.ends_with("#EXT-X-STREAM-INF:BANDWIDTH=1\nvod.m3u8\n"));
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
        let out = vtt(
            &[
                cue(3.5, 5.25, "Bonjour <b> & \"toi\""),
                cue(3661.0, 3662.0, "ligne un\n\n ligne --> deux"),
                cue(7.0, 7.0, "empty span"),
                cue(8.0, 9.0, "   "),
            ],
            None,
            TIMESTAMP_MAP,
        );
        assert_eq!(
            out,
            "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:126000,LOCAL:00:00:00.000\n\
             \n00:00:03.500 --> 00:00:05.250\nBonjour &lt;b&gt; &amp; \"toi\"\n\
             \n01:01:01.000 --> 01:01:02.000\nligne un\nligne --&gt; deux\n"
        );
        assert_eq!(
            vtt(&[], None, TIMESTAMP_MAP),
            format!("WEBVTT\n{TIMESTAMP_MAP}\n")
        );
    }

    #[test]
    fn a_style_goes_in_a_style_block_before_the_cues() {
        let style = CueStyle {
            color: "#f5d90a".into(),
            background: "transparent; } evil {".into(),
            shadow: Some("0 0 4px #000".into()),
        };
        assert_eq!(
            vtt(&[cue(1.0, 2.0, "Salut")], Some(&style), TIMESTAMP_MAP),
            "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:126000,LOCAL:00:00:00.000\n\
             \nSTYLE\n::cue {\n  color: #f5d90a;\n  background-color: transparent  evil ;\n\
             \x20 text-shadow: 0 0 4px #000;\n}\n\
             \n00:00:01.000 --> 00:00:02.000\nSalut\n"
        );
    }

    const LIVE: &str = "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:1\n\
        #EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-MAP:URI=\"local/init.mp4\"\n\
        #EXTINF:1.000000,\nlocal/seg_00000.m4s\n#EXTINF:1.000000,\nlocal/seg_00001.m4s\n\
        #EXTINF:2.000000,\nlocal/seg_00002.m4s\n#EXTINF:1.000000,\nlocal/seg_00003.m4s\n";

    #[test]
    fn the_live_playlist_reads_its_segments_and_times() {
        let live = LivePlaylist::parse(LIVE);
        let times: Vec<_> = live
            .segments
            .iter()
            .map(|s| (s.index, s.start, s.duration))
            .collect();
        assert_eq!(
            times,
            [(0, 0.0, 1.0), (1, 1.0, 1.0), (2, 2.0, 2.0), (3, 4.0, 1.0)]
        );
        // Rendered whole, it is what the remux wrote.
        assert_eq!(live.render(4), LIVE);
        assert_eq!(live.span(2), Some((0.5, 5.5)));
        assert_eq!(live.span(9), None);
    }

    #[test]
    fn the_hold_back_pauses_the_list_and_never_shrinks_it() {
        let live = LivePlaylist::parse(LIVE);
        // The newest segment ends at 5 s: 2 s behind lists those ending by 3.
        assert_eq!(live.held_count(2.0, 0), 2);
        // The TV has seen all four: they stay listed while the delay builds.
        assert_eq!(live.held_count(2.0, 4), 4);
        assert_eq!(live.held_count(0.0, 0), 4);
        assert!(!live.render(2).contains("seg_00002"));
        assert!(live.render(2).contains("#EXT-X-MAP:URI=\"local/init.mp4\""));
    }

    #[test]
    fn a_live_subtitle_playlist_mirrors_the_listed_segments() {
        let live = LivePlaylist::parse(LIVE);
        assert_eq!(
            live.subtitles(3, "source"),
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n\
             #EXTINF:1.000,\nsource/0.vtt\n#EXTINF:1.000,\nsource/1.vtt\n#EXTINF:2.000,\nsource/2.vtt\n"
        );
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
