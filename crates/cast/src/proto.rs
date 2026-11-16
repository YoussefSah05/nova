//! The Cast wire format: each frame is a 4-byte big-endian length followed
//! by a protobuf `CastMessage`. Payloads are JSON strings on a namespace.

use prost::Message;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::CastError;

/// Cast messages are capped at 64 KiB; anything larger is refused.
pub const MAX_FRAME: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, prost::Enumeration)]
#[repr(i32)]
pub enum ProtocolVersion {
    Castv210 = 0,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, prost::Enumeration)]
#[repr(i32)]
pub enum PayloadType {
    String = 0,
    Binary = 1,
}

/// `CastMessage` from the Cast channel protocol (proto2, fields 1–7).
#[derive(Clone, PartialEq, Message)]
pub struct CastMessage {
    #[prost(enumeration = "ProtocolVersion", required, tag = "1")]
    pub protocol_version: i32,
    #[prost(string, required, tag = "2")]
    pub source_id: String,
    #[prost(string, required, tag = "3")]
    pub destination_id: String,
    #[prost(string, required, tag = "4")]
    pub namespace: String,
    #[prost(enumeration = "PayloadType", required, tag = "5")]
    pub payload_type: i32,
    #[prost(string, optional, tag = "6")]
    pub payload_utf8: Option<String>,
    #[prost(bytes = "vec", optional, tag = "7")]
    pub payload_binary: Option<Vec<u8>>,
}

impl CastMessage {
    /// A JSON payload from `source` to `destination` on `namespace`.
    pub fn json(
        source: &str,
        destination: &str,
        namespace: &str,
        payload: &serde_json::Value,
    ) -> Self {
        Self {
            protocol_version: ProtocolVersion::Castv210 as i32,
            source_id: source.to_string(),
            destination_id: destination.to_string(),
            namespace: namespace.to_string(),
            payload_type: PayloadType::String as i32,
            payload_utf8: Some(payload.to_string()),
            payload_binary: None,
        }
    }

    /// The JSON payload, if this is a string message that parses.
    pub fn payload(&self) -> Option<serde_json::Value> {
        serde_json::from_str(self.payload_utf8.as_deref()?).ok()
    }
}

pub async fn write_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    message: &CastMessage,
) -> Result<(), CastError> {
    let body = message.encode_to_vec();
    if body.len() > MAX_FRAME {
        return Err(CastError::FrameTooLarge(body.len()));
    }
    // The cap above keeps the length within u32.
    let len = body.len() as u32;
    let mut frame = Vec::with_capacity(4 + body.len());
    frame.extend_from_slice(&len.to_be_bytes());
    frame.extend_from_slice(&body);
    writer.write_all(&frame).await?;
    writer.flush().await?;
    Ok(())
}

pub async fn read_frame<R: AsyncRead + Unpin>(reader: &mut R) -> Result<CastMessage, CastError> {
    let len = reader.read_u32().await? as usize;
    if len > MAX_FRAME {
        return Err(CastError::FrameTooLarge(len));
    }
    let mut body = vec![0; len];
    reader.read_exact(&mut body).await?;
    Ok(CastMessage::decode(body.as_slice())?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_frame_round_trips() {
        let message = CastMessage::json(
            "sender-0",
            "receiver-0",
            "urn:x-cast:com.google.cast.tp.heartbeat",
            &serde_json::json!({"type": "PING"}),
        );
        let (mut a, mut b) = tokio::io::duplex(1024);
        write_frame(&mut a, &message).await.unwrap();
        let back = read_frame(&mut b).await.unwrap();
        assert_eq!(back, message);
        assert_eq!(back.payload().unwrap()["type"], "PING");
    }

    #[tokio::test]
    async fn the_length_prefix_is_big_endian() {
        let message = CastMessage::json("a", "b", "c", &serde_json::json!({}));
        let mut bytes = Vec::new();
        write_frame(&mut bytes, &message).await.unwrap();
        let len = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
        assert_eq!(len, bytes.len() - 4);
    }

    #[tokio::test]
    async fn an_oversized_frame_is_refused() {
        let (mut a, mut b) = tokio::io::duplex(64);
        tokio::spawn(async move {
            let _ = a.write_all(&((MAX_FRAME as u32) + 1).to_be_bytes()).await;
        });
        assert!(matches!(
            read_frame(&mut b).await,
            Err(CastError::FrameTooLarge(_))
        ));
        let huge = CastMessage::json("a", "b", "c", &serde_json::json!("x".repeat(MAX_FRAME)));
        assert!(matches!(
            write_frame(&mut Vec::new(), &huge).await,
            Err(CastError::FrameTooLarge(_))
        ));
    }
}
