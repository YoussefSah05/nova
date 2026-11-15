//! Artifact keys: the identity of anything a stage produces.
//!
//! A key names the stage, every input it read and every model it ran, so a
//! cached result is reused only when all of them match, and a new model
//! revision invalidates exactly what depends on it. The provenance is a JSON
//! object (readable in the database); its SHA-256 is the compact form.
//! Object keys are serialised in sorted order, so the provenance does not
//! depend on the order fields were added.

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

/// One model a stage ran, by manifest id and pinned revision.
#[derive(Debug, Clone, Copy)]
pub struct ModelRef<'a> {
    pub id: &'a str,
    pub revision: &'a str,
}

#[derive(Debug, Clone)]
pub struct ArtifactKey {
    fields: Map<String, Value>,
}

/// Lower-case hex SHA-256.
pub fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

impl ArtifactKey {
    /// `pipeline` names the stage and its version, e.g. `caption-translation-v1`.
    pub fn new(pipeline: &str) -> Self {
        let mut fields = Map::new();
        fields.insert("pipeline".into(), Value::from(pipeline));
        Self { fields }
    }

    /// A parameter that changes the output (language, decoding, ...).
    pub fn param(mut self, name: &str, value: impl Into<Value>) -> Self {
        self.fields.insert(name.into(), value.into());
        self
    }

    /// An input identified by the hash of its content.
    pub fn input_hash(self, name: &str, content: &[u8]) -> Self {
        let hash = sha256_hex(content);
        self.param(name, hash)
    }

    /// The models that produced the artifact, in the order they ran.
    pub fn models<'a>(mut self, models: impl IntoIterator<Item = ModelRef<'a>>) -> Self {
        let list = models
            .into_iter()
            .map(|m| {
                let mut entry = Map::new();
                entry.insert("id".into(), Value::from(m.id));
                entry.insert("revision".into(), Value::from(m.revision));
                Value::Object(entry)
            })
            .collect();
        self.fields.insert("models".into(), Value::Array(list));
        self
    }

    /// The readable identity, stored next to the artifact.
    pub fn provenance(&self) -> String {
        Value::Object(self.fields.clone()).to_string()
    }

    /// The compact identity: SHA-256 of the provenance.
    pub fn digest(&self) -> String {
        sha256_hex(self.provenance().as_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provenance_is_independent_of_field_order() {
        let a = ArtifactKey::new("p").param("a", 1).param("b", "x");
        let b = ArtifactKey::new("p").param("b", "x").param("a", 1);
        assert_eq!(a.provenance(), b.provenance());
        assert_eq!(a.digest(), b.digest());
    }

    #[test]
    fn every_input_and_model_changes_the_key() {
        let model = |rev| ModelRef {
            id: "m",
            revision: rev,
        };
        let base = || ArtifactKey::new("p").input_hash("source", b"hello");
        let k = base().models([model("1")]).digest();
        assert_ne!(k, base().models([model("2")]).digest());
        assert_ne!(
            k,
            ArtifactKey::new("p")
                .input_hash("source", b"hullo")
                .models([model("1")])
                .digest()
        );
        assert_ne!(
            k,
            ArtifactKey::new("q")
                .input_hash("source", b"hello")
                .models([model("1")])
                .digest()
        );
    }

    #[test]
    fn models_keep_their_run_order() {
        let first = ModelRef {
            id: "a",
            revision: "1",
        };
        let second = ModelRef {
            id: "b",
            revision: "1",
        };
        let ab = ArtifactKey::new("p").models([first, second]).provenance();
        let ba = ArtifactKey::new("p").models([second, first]).provenance();
        assert_ne!(ab, ba);
        assert!(ab.contains(r#""models":[{"id":"a","revision":"1"},{"id":"b","revision":"1"}]"#));
    }

    #[test]
    fn input_hash_is_lowercase_sha256() {
        let p = ArtifactKey::new("p").input_hash("h", b"abc").provenance();
        assert!(p.contains("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
    }
}
