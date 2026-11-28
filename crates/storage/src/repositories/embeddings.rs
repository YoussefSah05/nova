//! Persisted embedding vectors for semantic search (hybrid retrieval).
//!
//! Enrichment already embeds every catalog row on-device; we store those vectors
//! here so meaning-based search costs no extra inference. Transcript segments are
//! embedded lazily on the first dialogue semantic search and cached the same way.
//! Vectors are float32, little-endian, in a BLOB; brute-force cosine in
//! `nova_search` ranks them (no ANN extension at Nova's scale).

use sqlx::SqlitePool;

use crate::error::StorageError;

/// Longest embedding text kept in `embedding_text_cache`; catalog titles are
/// far shorter, and longer texts are simply embedded again.
pub const MAX_CACHED_TEXT: usize = 1024;

pub struct EmbeddingRepository<'a> {
    pool: &'a SqlitePool,
}

/// Encode a vector as a little-endian f32 BLOB.
pub fn to_blob(vector: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(vector.len() * 4);
    for v in vector {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    bytes
}

/// Decode a little-endian f32 BLOB back into a vector. Trailing bytes that don't
/// form a full f32 are ignored (defensive; the writer never produces them).
pub fn from_blob(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

impl<'a> EmbeddingRepository<'a> {
    /// The revision of a search-vector table (`"catalog"` or `"series"`):
    /// it changes whenever any of its vectors is written or deleted, so a
    /// cached copy with the same revision is exactly what the table holds.
    pub async fn revision(&self, name: &str) -> Result<i64, StorageError> {
        let revision = sqlx::query_scalar!(
            r#"SELECT revision as "revision!: i64" FROM vector_revisions WHERE name = ?"#,
            name,
        )
        .fetch_optional(self.pool)
        .await?;
        Ok(revision.unwrap_or(0))
    }

    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    /// Upsert `(content_id, vector)` rows for one `kind`/`model` (one
    /// transaction). Re-running enrichment overwrites cleanly.
    pub async fn upsert_many(
        &self,
        kind: &str,
        model: &str,
        rows: &[(i64, Vec<f32>)],
    ) -> Result<(), StorageError> {
        let mut tx = self.pool.begin().await?;
        for (id, vector) in rows {
            let blob = to_blob(vector);
            sqlx::query!(
                "INSERT OR REPLACE INTO catalog_embeddings (content_kind, content_id, model, vector)
                 VALUES (?, ?, ?, ?)",
                kind,
                id,
                model,
                blob,
            )
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Cached vectors for exactly these texts, aligned with `texts` (`None`
    /// for a miss). One lookup per text on one connection.
    pub async fn cached_text_vectors(
        &self,
        model: &str,
        texts: &[String],
    ) -> Result<Vec<Option<Vec<f32>>>, StorageError> {
        let mut conn = self.pool.acquire().await?;
        let mut out = Vec::with_capacity(texts.len());
        for text in texts {
            let row = sqlx::query_scalar!(
                "SELECT vector FROM embedding_text_cache WHERE model = ? AND text = ?",
                model,
                text,
            )
            .fetch_optional(&mut *conn)
            .await?;
            out.push(row.map(|blob| from_blob(&blob)));
        }
        Ok(out)
    }

    /// Store newly embedded `fresh` vectors and mark `reused` texts as used
    /// at `now` (only their timestamp is written), then drop this model's
    /// entries unused since `stale_before`. Writes commit in chunks so a large
    /// catalog never holds the profile's write lock for long. Texts longer
    /// than [`MAX_CACHED_TEXT`] bytes are not cached.
    pub async fn remember_text_vectors(
        &self,
        model: &str,
        fresh: &[(&str, &[f32])],
        reused: &[&str],
        now: i64,
        stale_before: i64,
    ) -> Result<(), StorageError> {
        for chunk in fresh.chunks(2_000) {
            let mut tx = self.pool.begin().await?;
            for (text, vector) in chunk {
                if text.len() > MAX_CACHED_TEXT || vector.is_empty() {
                    continue;
                }
                let blob = to_blob(vector);
                sqlx::query!(
                    "INSERT INTO embedding_text_cache (model, text, vector, used_at)
                     VALUES (?, ?, ?, ?)
                     ON CONFLICT (model, text) DO UPDATE
                     SET vector = excluded.vector, used_at = excluded.used_at",
                    model,
                    text,
                    blob,
                    now,
                )
                .execute(&mut *tx)
                .await?;
            }
            tx.commit().await?;
        }
        for chunk in reused.chunks(2_000) {
            let mut tx = self.pool.begin().await?;
            for text in chunk {
                sqlx::query!(
                    "UPDATE embedding_text_cache SET used_at = ? WHERE model = ? AND text = ?",
                    now,
                    model,
                    text,
                )
                .execute(&mut *tx)
                .await?;
            }
            tx.commit().await?;
        }
        sqlx::query!(
            "DELETE FROM embedding_text_cache WHERE model = ? AND used_at < ?",
            model,
            stale_before,
        )
        .execute(self.pool)
        .await?;
        Ok(())
    }

    /// Load every catalog vector for a source + kind + model as `(id, vector)`.
    pub async fn load_catalog(
        &self,
        source_id: i64,
        kind: &str,
        model: &str,
    ) -> Result<Vec<(i64, Vec<f32>)>, StorageError> {
        let rows = if kind == "live" {
            sqlx::query!(
                r#"SELECT ce.content_id as "id!: i64", ce.vector as "vector!: Vec<u8>"
                   FROM catalog_embeddings ce
                   JOIN channels c ON c.id = ce.content_id
                   WHERE ce.content_kind = 'live' AND ce.model = ? AND c.source_id = ?"#,
                model,
                source_id,
            )
            .fetch_all(self.pool)
            .await?
            .into_iter()
            .map(|r| (r.id, from_blob(&r.vector)))
            .collect()
        } else {
            sqlx::query!(
                r#"SELECT ce.content_id as "id!: i64", ce.vector as "vector!: Vec<u8>"
                   FROM catalog_embeddings ce
                   JOIN vod_items v ON v.id = ce.content_id
                   WHERE ce.content_kind = 'movie' AND ce.model = ? AND v.source_id = ?"#,
                model,
                source_id,
            )
            .fetch_all(self.pool)
            .await?
            .into_iter()
            .map(|r| (r.id, from_blob(&r.vector)))
            .collect()
        };
        Ok(rows)
    }

    /// Segments of a transcript that don't yet have an embedding for `model`,
    /// as `(segment_id, text)` — the lazy embed worklist for dialogue search.
    pub async fn segments_missing_embeddings(
        &self,
        transcript_id: i64,
        model: &str,
    ) -> Result<Vec<(i64, String)>, StorageError> {
        let rows = sqlx::query!(
            r#"SELECT ts.id as "id!: i64", ts.text as "text!: String"
               FROM transcript_segments ts
               WHERE ts.transcript_id = ?
                 AND NOT EXISTS (
                   SELECT 1 FROM catalog_embeddings ce
                   WHERE ce.content_kind = 'segment' AND ce.content_id = ts.id AND ce.model = ?
                 )
               ORDER BY ts.start_sec ASC"#,
            transcript_id,
            model,
        )
        .fetch_all(self.pool)
        .await?;
        Ok(rows.into_iter().map(|r| (r.id, r.text)).collect())
    }

    /// Load segment vectors for a transcript + model as `(segment_id, vector)`.
    pub async fn load_segments(
        &self,
        transcript_id: i64,
        model: &str,
    ) -> Result<Vec<(i64, Vec<f32>)>, StorageError> {
        let rows = sqlx::query!(
            r#"SELECT ce.content_id as "id!: i64", ce.vector as "vector!: Vec<u8>"
               FROM catalog_embeddings ce
               JOIN transcript_segments ts ON ts.id = ce.content_id
               WHERE ce.content_kind = 'segment' AND ts.transcript_id = ? AND ce.model = ?"#,
            transcript_id,
            model,
        )
        .fetch_all(self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|r| (r.id, from_blob(&r.vector)))
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::init_profile_db;
    use crate::repositories::TranscriptRepository;
    use nova_core::TranscriptSegment;

    async fn temp_pool() -> (tempfile::TempDir, SqlitePool) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("profile.db");
        let pool = init_profile_db(path.to_str().unwrap()).await.unwrap();
        (dir, pool)
    }

    #[tokio::test]
    async fn revisions_track_every_change_to_cached_vectors() {
        let (_dir, pool) = temp_pool().await;
        let repo = EmbeddingRepository::new(&pool);
        let catalog = || async {
            EmbeddingRepository::new(&pool)
                .revision("catalog")
                .await
                .unwrap()
        };
        let series = || async {
            EmbeddingRepository::new(&pool)
                .revision("series")
                .await
                .unwrap()
        };

        let r0 = catalog().await;
        repo.upsert_many("movie", "m", &[(1, vec![1.0, 0.0])])
            .await
            .unwrap();
        let r1 = catalog().await;
        assert!(r1 > r0, "a new film vector is a new revision");
        // Same row count, different vector: still a new revision.
        repo.upsert_many("movie", "m", &[(1, vec![0.0, 1.0])])
            .await
            .unwrap();
        let r2 = catalog().await;
        assert!(r2 > r1);
        repo.upsert_many("live", "m", &[(7, vec![1.0, 1.0])])
            .await
            .unwrap();
        let r3 = catalog().await;
        assert!(r3 > r2);
        // Dialogue vectors are never cached: they leave the revision alone.
        repo.upsert_many("segment", "m", &[(9, vec![1.0, 0.0])])
            .await
            .unwrap();
        assert_eq!(catalog().await, r3);
        sqlx::query("DELETE FROM catalog_embeddings WHERE content_kind = 'movie'")
            .execute(&pool)
            .await
            .unwrap();
        let r4 = catalog().await;
        assert!(r4 > r3, "a deleted vector is a new revision");

        let source = crate::SourceRepository::new(&pool)
            .create("m3u", "fixture", "https://example.invalid/list")
            .await
            .unwrap()
            .id;
        let s0 = series().await;
        crate::SeriesRepository::new(&pool)
            .apply_embeddings(source, "m", &[("Dark".into(), vec![1.0, 0.0])])
            .await
            .unwrap_or_else(|e| panic!("series vectors: {e}"));
        assert!(series().await > s0);
        assert_eq!(
            catalog().await,
            r4,
            "series vectors don't touch the catalog revision"
        );
    }

    #[test]
    fn blob_round_trips() {
        let v = vec![0.0f32, 1.5, -2.25, 3.125];
        assert_eq!(from_blob(&to_blob(&v)), v);
        assert_eq!(to_blob(&v).len(), v.len() * 4);
    }

    #[tokio::test]
    async fn segment_vectors_track_their_segments() {
        let (_dir, pool) = temp_pool().await;
        let tr = TranscriptRepository::new(&pool);
        let id = tr
            .get_or_create_transcript("k", "vod", 1, 0, "ar", "m", "/a.vtt", "/a.json")
            .await
            .unwrap();
        tr.append_segments(
            id,
            &[TranscriptSegment {
                seq: 0,
                start_sec: 0.0,
                end_sec: 1.0,
                text: "hello".into(),
                words: None,
            }],
        )
        .await
        .unwrap();
        let seg: i64 = sqlx::query_scalar("SELECT id FROM transcript_segments LIMIT 1")
            .fetch_one(&pool)
            .await
            .unwrap();

        let repo = EmbeddingRepository::new(&pool);
        // Initially missing, then embedded.
        assert_eq!(
            repo.segments_missing_embeddings(id, "m")
                .await
                .unwrap()
                .len(),
            1
        );
        repo.upsert_many("segment", "m", &[(seg, vec![1.0, 0.0, 0.0])])
            .await
            .unwrap();
        assert!(repo
            .segments_missing_embeddings(id, "m")
            .await
            .unwrap()
            .is_empty());
        assert_eq!(repo.load_segments(id, "m").await.unwrap().len(), 1);

        // Clearing the transcript fires the delete trigger → vectors gone.
        tr.clear_all().await.unwrap();
        assert!(repo.load_segments(id, "m").await.unwrap().is_empty());
    }
}
