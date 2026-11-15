//! The service-level model of Nova's local AI work.
//!
//! Transcription, translation and (later) dubbing are *services* a caller asks
//! for; each expands into *stages* that work through a title in time *ranges*,
//! as far ahead of the playhead as their *horizon* allows, and store what they
//! produce under an *artifact key* that names every input and model, so a later
//! request reuses it instead of computing it again.
//!
//! This crate is pure (no Tauri, no database, no models): the desktop app runs
//! the stages; the rules they share live here and are tested here.

pub mod artifact;
pub mod coverage;
pub mod horizon;
pub mod job;
pub mod retry;
