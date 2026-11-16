//! What a Cast device can decode, from the model name it advertises (`md`).
//!
//! Google's supported-media page lists HEVC for Chromecast Ultra and the
//! Google TV devices, and H.264 only for the earlier Chromecasts. Model
//! strings beyond those below aren't documented, so anything else is
//! unknown and the caller should send H.264.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Support {
    Yes,
    No,
    Unknown,
}

pub fn hevc_support(model: Option<&str>) -> Support {
    match model.map(str::trim) {
        Some("Chromecast Ultra") | Some("Google TV Streamer") => Support::Yes,
        // Generations 1–3 report plain "Chromecast". A Google TV device
        // reporting the same name would be transcoded needlessly, which is
        // safe.
        Some("Chromecast") => Support::No,
        _ => Support::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_models_are_trusted_with_hevc() {
        assert_eq!(hevc_support(Some("Chromecast Ultra")), Support::Yes);
        assert_eq!(hevc_support(Some("Chromecast")), Support::No);
        assert_eq!(hevc_support(Some("BRAVIA 4K")), Support::Unknown);
        assert_eq!(hevc_support(None), Support::Unknown);
    }
}
