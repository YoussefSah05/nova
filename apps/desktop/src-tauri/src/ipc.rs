// IPC types shared between the Rust backend and the TypeScript frontend.
// IPC contract: docs/ipc-contract.md

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", content = "message")]
pub enum ApiError {
    NotFound(String),
    StorageError(String),
    Conflict(String),
    /// The request itself is invalid (e.g. a malformed credential).
    InvalidInput(String),
    Internal(String),
}

impl ApiError {
    /// The text shown to the user.
    pub fn message(&self) -> &str {
        match self {
            Self::NotFound(m)
            | Self::StorageError(m)
            | Self::Conflict(m)
            | Self::InvalidInput(m)
            | Self::Internal(m) => m,
        }
    }
}

impl From<nova_storage::StorageError> for ApiError {
    fn from(e: nova_storage::StorageError) -> Self {
        match e {
            nova_storage::StorageError::NotFound => ApiError::NotFound("not found".into()),
            other => ApiError::Internal(other.to_string()),
        }
    }
}
