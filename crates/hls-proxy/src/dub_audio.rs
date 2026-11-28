//! A dub played on the Mac as it is made: an audio-only VOD HLS playlist the
//! player adds as an extra audio track (mpv `audio-add`), its 4 s segments
//! served by a [`DubAudioSource`] — the dub where it is rendered, the
//! original audio elsewhere. Segments are PCM in MPEG-TS on the title's clock
//! (`nova_media::pcm::hls_pcm_segment`), so they join without gaps and stay in
//! sync with the video through seeks.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use nova_media::vod_hls::{segment_count, SEGMENT_SEC};
use tokio::sync::Mutex;
use uuid::Uuid;

/// One segment's bytes (MPEG-TS), or `None` when it can't be made.
pub type DubSegmentFuture = Pin<Box<dyn Future<Output = Option<Vec<u8>>> + Send>>;

/// Where a dub track's audio comes from.
pub trait DubAudioSource: Send + Sync {
    /// The audio of `[from_sec, to_sec)` in title seconds, as an MPEG-TS
    /// segment timestamped from `from_sec`.
    fn segment(&self, from_sec: f64, to_sec: f64) -> DubSegmentFuture;
}

/// A dub track the proxy serves.
#[derive(Clone)]
pub struct DubAudio {
    pub duration_sec: f64,
    pub source: Arc<dyn DubAudioSource>,
}

/// The dub tracks being served, by token.
#[derive(Clone, Default)]
pub struct DubRegistry {
    tracks: Arc<Mutex<HashMap<String, DubAudio>>>,
}

impl DubRegistry {
    /// Serve `audio`; its playlist is at `/dub/{token}/audio.m3u8`.
    pub async fn register(&self, audio: DubAudio) -> String {
        let token = Uuid::new_v4().to_string();
        self.tracks.lock().await.insert(token.clone(), audio);
        token
    }

    pub async fn release(&self, token: &str) {
        self.tracks.lock().await.remove(token);
    }

    pub async fn get(&self, token: &str) -> Option<DubAudio> {
        self.tracks.lock().await.get(token).cloned()
    }
}

/// The path of a dub track's playlist on the proxy.
pub fn playlist_path(token: &str) -> String {
    format!("/dub/{token}/audio.m3u8")
}

/// The track's VOD playlist: every segment of the title.
pub fn audio_playlist(duration_sec: f64) -> String {
    nova_media::vod_hls::playlist(duration_sec, |n| format!("{n}.ts"))
}

/// Segment `n`'s span in title seconds, or `None` past the end.
pub fn segment_span(duration_sec: f64, n: u32) -> Option<(f64, f64)> {
    if n >= segment_count(duration_sec) {
        return None;
    }
    let from = f64::from(n) * SEGMENT_SEC;
    Some((from, (from + SEGMENT_SEC).min(duration_sec)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_playlist_lists_every_segment_of_the_title() {
        let list = audio_playlist(10.0);
        assert!(list.contains("0.ts") && list.contains("1.ts") && list.contains("2.ts"));
        assert!(!list.contains("3.ts"));
        assert!(list.contains("#EXT-X-ENDLIST"));
        assert_eq!(segment_span(10.0, 2), Some((8.0, 10.0)));
        assert_eq!(segment_span(10.0, 3), None);
    }

    struct Silent;
    impl DubAudioSource for Silent {
        fn segment(&self, _: f64, _: f64) -> DubSegmentFuture {
            Box::pin(async { Some(vec![0x47]) })
        }
    }

    #[tokio::test]
    async fn tracks_are_served_until_released() {
        let registry = DubRegistry::default();
        let token = registry
            .register(DubAudio {
                duration_sec: 8.0,
                source: Arc::new(Silent),
            })
            .await;
        assert!(registry.get(&token).await.is_some());
        registry.release(&token).await;
        assert!(registry.get(&token).await.is_none());
    }
}
