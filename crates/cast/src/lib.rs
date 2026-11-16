//! Google Cast sender: find Cast devices on the home network and drive the
//! Default Media Receiver on one of them.
//!
//! - [`proto`]: the wire format — a 4-byte big-endian length, then a
//!   protobuf `CastMessage` whose payload is JSON on a namespace.
//! - [`client`]: one TLS connection to a device (port 8009) with heartbeat,
//!   request/reply matching and status events; launch, load, transport and
//!   volume calls.
//! - [`discovery`]: `_googlecast._tcp` over mDNS.
//! - [`capability`]: what a device model can decode.
//!
//! The device is the playback engine: Nova hands it a URL on its cast
//! listener (`nova-hls-proxy`) and stays the controller.

pub mod capability;
pub mod client;
pub mod discovery;
pub mod messages;
pub mod proto;

use thiserror::Error;

pub use capability::{hevc_support, Support};
pub use client::{CastClient, CastEvent, Timing, DEFAULT_MEDIA_RECEIVER};
pub use discovery::{CastDevice, DeviceEvent, Discovery};
pub use messages::{
    AppSession, IdleReason, LoadRequest, MediaStatus, PlayerState, ReceiverStatus, TextTrack,
};

#[derive(Debug, Error)]
pub enum CastError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("TLS error: {0}")]
    Tls(#[from] rustls::Error),
    #[error("malformed Cast message: {0}")]
    Decode(#[from] prost::DecodeError),
    #[error("malformed Cast payload: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Cast frame of {0} bytes is over the limit")]
    FrameTooLarge(usize),
    #[error("discovery error: {0}")]
    Discovery(#[from] mdns_sd::Error),
    #[error("the device connection is closed")]
    Closed,
    #[error("the device didn't answer in time")]
    Timeout,
    #[error("the media app didn't start on the device")]
    LaunchFailed,
    #[error("nothing is loaded on the device")]
    NoMedia,
    #[error("the device couldn't load the stream ({kind})")]
    LoadFailed {
        kind: String,
        reason: Option<String>,
    },
    #[error("the device refused the request ({kind})")]
    Refused {
        kind: String,
        reason: Option<String>,
    },
}
