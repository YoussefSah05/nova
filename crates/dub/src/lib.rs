//! Nova's dubbing pipeline (plan: `docs/implementation/ai-engine-plan-2026-11.md`,
//! D1 contract: `docs/implementation/dub-d1-offline.md`).
//!
//! - [`plan`]: transcript segments merged into lines, with slot and room.
//! - [`speakers`]: provisional speaker grouping and voice references.
//! - [`script`]: what each line says: the cleaned translation, or the actor's own
//!   audio for efforts, lone names and invented translations.
//! - [`fit`]: the fitting ladder (slot → room → retake → stretch → overflow).
//! - [`mix`]: BS.1770 loudness matching, the dialogue duck and the mix.
//! - [`worker`]: the client for the out-of-process dub worker (separation,
//!   speaker embeddings, voice-cloning TTS).
//! - [`pipeline`]: one title end to end, over those pieces.
//! - [`rendered`]: a dub track's rendered windows on disk, read back by span for
//!   the player.
//! - [`window`]: a title dubbed window by window, with its speakers kept across
//!   windows, so the dub plays while it is made.

pub mod fit;
pub mod mix;
pub mod pipeline;
pub mod plan;
pub mod rendered;
pub mod script;
pub mod speakers;
pub mod window;
pub mod worker;
