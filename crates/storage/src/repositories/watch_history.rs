use nova_core::catalog::media::episode_binding_key;
use nova_core::{now_ts, ContinueSection, ContinueWatchingItem, EpisodeNumberingKind};
use sqlx::{Sqlite, SqlitePool, Transaction};

use crate::error::StorageError;
use crate::repositories::canonical::CanonicalRepository;

/// A `watch_history` row captured before a refresh, keyed by the media's
/// `stream_url` so it can be re-pointed at the new row IDs after re-import.
/// Episodes whose rows are not back after the refresh (Xtream episodes are
/// re-fetched lazily) are parked in `pending_episode_history` instead.
#[derive(Debug, Clone)]
pub struct WatchSnapshot {
    pub media_kind: String,
    pub stream_url: String,
    /// The series an episode belonged to (episodes only).
    pub series_title: Option<String>,
    pub position_sec: f64,
    pub duration_sec: Option<f64>,
    pub completed: bool,
    pub watched_at: i64,
    pub caption_mode: Option<String>,
}

/// The canonical identity of an episode row: its series entity and durable
/// episode key, plus the row's coordinates.
struct EpisodeIdentity {
    series_entity: String,
    episode_key: String,
    season: i64,
    episode: i64,
}

/// Resume state for a single media item. Returned by [`WatchHistoryRepository::resume_position`].
#[derive(Debug, Clone, Copy)]
pub struct ResumePosition {
    pub position_sec: f64,
    pub duration_sec: Option<f64>,
    pub completed: bool,
}

pub struct WatchHistoryRepository<'a> {
    pool: &'a SqlitePool,
}

impl<'a> WatchHistoryRepository<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    /// INSERT-OR-REPLACE on (media_kind, media_id). Called periodically while
    /// the player is open (e.g. every 5s) so the Continue Watching shelf and
    /// the player's "resume" hint stay current.
    ///
    /// `caption_mode` is the user's caption selection at the time of write
    /// ('off' | 'source' | 'translation:<lang>' | 'dual:<src>:<tgt>'). In
    /// Phase 5 the frontend always sends 'off'; Phase 6/7 will pass real values.
    /// `None` leaves the existing value untouched so a Phase 5 client can't
    /// clobber a preference written by a future build.
    pub async fn record_progress(
        &self,
        media_kind: &str,
        media_id: i64,
        position_sec: f64,
        duration_sec: Option<f64>,
        completed: bool,
        caption_mode: Option<&str>,
    ) -> Result<(), StorageError> {
        let watched_at = now_ts();
        let completed_flag: i64 = if completed { 1 } else { 0 };
        // Take the write lock up front: the entity lookups below read first,
        // and a deferred read→write upgrade overlapping another writer (an
        // import, a series re-fetch) fails with SQLITE_BUSY instead of
        // waiting out the busy timeout.
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        // Movie resume/completion is owned by the canonical entity; the
        // row-keyed history is kept as its legacy mirror.
        if media_kind == "vod" {
            if let Some(entity) = CanonicalRepository::entity_for_vod_tx(&mut tx, media_id).await? {
                CanonicalRepository::record_progress_conn(
                    &mut tx,
                    &entity,
                    position_sec,
                    duration_sec,
                    completed,
                    caption_mode,
                )
                .await?;
            }
        }
        // Episode progress is owned by the series entity under the episode's
        // durable key; the row-keyed history below is its legacy mirror.
        if media_kind == "episode" {
            Self::record_episode_state_tx(
                &mut tx,
                media_id,
                position_sec,
                duration_sec,
                completed,
                caption_mode,
                watched_at,
            )
            .await?;
        }
        sqlx::query!(
            r#"
            INSERT INTO watch_history (media_kind, media_id, position_sec, duration_sec, watched_at, completed, caption_mode)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(media_kind, media_id) DO UPDATE SET
                position_sec = excluded.position_sec,
                duration_sec = COALESCE(excluded.duration_sec, watch_history.duration_sec),
                watched_at   = excluded.watched_at,
                completed    = excluded.completed,
                caption_mode = COALESCE(excluded.caption_mode, watch_history.caption_mode)
            "#,
            media_kind,
            media_id,
            position_sec,
            duration_sec,
            watched_at,
            completed_flag,
            caption_mode,
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// The series entity and durable key of an episode row, when its series
    /// is bound (always, after the series compiler).
    async fn episode_identity_conn(
        conn: &mut sqlx::SqliteConnection,
        episode_row: i64,
    ) -> Result<Option<EpisodeIdentity>, StorageError> {
        let row = sqlx::query!(
            r#"SELECT b.entity_id as "entity_id!: String",
                      e.episode_key as "episode_key?: String",
                      e.stream_url as "stream_url!: String",
                      e.season as "season!: i64",
                      e.episode as "episode!: i64"
               FROM series_episodes e
               JOIN series_bindings b
                 ON b.source_id = e.source_id AND b.series_title = e.series_title
               WHERE e.id = ?"#,
            episode_row,
        )
        .fetch_optional(&mut *conn)
        .await?;
        Ok(row.map(|r| EpisodeIdentity {
            episode_key: r
                .episode_key
                .unwrap_or_else(|| episode_binding_key(&r.stream_url)),
            series_entity: r.entity_id,
            season: r.season,
            episode: r.episode,
        }))
    }

    async fn record_episode_state_tx(
        tx: &mut Transaction<'_, Sqlite>,
        episode_row: i64,
        position_sec: f64,
        duration_sec: Option<f64>,
        completed: bool,
        caption_mode: Option<&str>,
        watched_at: i64,
    ) -> Result<(), StorageError> {
        let Some(id) = Self::episode_identity_conn(tx, episode_row).await? else {
            return Ok(());
        };
        let completed: i64 = completed.into();
        sqlx::query!(
            r#"INSERT INTO episode_watch_state
                   (series_entity_id, episode_key, season, episode, position_sec, duration_sec,
                    watched_at, completed, caption_mode)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(series_entity_id, episode_key) DO UPDATE SET
                   season       = excluded.season,
                   episode      = excluded.episode,
                   position_sec = excluded.position_sec,
                   duration_sec = COALESCE(excluded.duration_sec, episode_watch_state.duration_sec),
                   watched_at   = excluded.watched_at,
                   completed    = excluded.completed,
                   caption_mode = COALESCE(excluded.caption_mode, episode_watch_state.caption_mode)"#,
            id.series_entity,
            id.episode_key,
            id.season,
            id.episode,
            position_sec,
            duration_sec,
            watched_at,
            completed,
            caption_mode,
        )
        .execute(&mut **tx)
        .await?;
        Ok(())
    }

    /// Seed entity-owned progress for an episode row from older history
    /// (re-attached parked history), keeping any newer entity state.
    async fn seed_episode_state_tx(
        tx: &mut Transaction<'_, Sqlite>,
        episode_row: i64,
        position_sec: f64,
        duration_sec: Option<f64>,
        completed: bool,
        caption_mode: Option<&str>,
        watched_at: i64,
    ) -> Result<(), StorageError> {
        let Some(id) = Self::episode_identity_conn(tx, episode_row).await? else {
            return Ok(());
        };
        let completed: i64 = completed.into();
        sqlx::query!(
            r#"INSERT INTO episode_watch_state
                   (series_entity_id, episode_key, season, episode, position_sec, duration_sec,
                    watched_at, completed, caption_mode)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(series_entity_id, episode_key) DO UPDATE SET
                   season       = excluded.season,
                   episode      = excluded.episode,
                   position_sec = excluded.position_sec,
                   duration_sec = excluded.duration_sec,
                   watched_at   = excluded.watched_at,
                   completed    = excluded.completed,
                   caption_mode = excluded.caption_mode
               WHERE excluded.watched_at > episode_watch_state.watched_at"#,
            id.series_entity,
            id.episode_key,
            id.season,
            id.episode,
            position_sec,
            duration_sec,
            watched_at,
            completed,
            caption_mode,
        )
        .execute(&mut **tx)
        .await?;
        Ok(())
    }

    /// Upgrade step run after the series backfill: key episode rows written
    /// before 0037, then seed entity-owned episode progress from the legacy
    /// row-keyed history (parked history follows when re-attached). Each source
    /// is keyed in one `BEGIN IMMEDIATE` transaction; seeding keeps the most
    /// recent record and never overwrites newer entity state, so it is
    /// idempotent and cheap once done.
    pub async fn backfill_episode_state(&self) -> Result<(), StorageError> {
        let pending = sqlx::query_scalar!(
            r#"SELECT DISTINCT source_id as "source_id!: i64"
               FROM series_episodes WHERE episode_key IS NULL"#,
        )
        .fetch_all(self.pool)
        .await?;
        for source_id in pending {
            let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
            let rows = sqlx::query!(
                r#"SELECT id as "id!: i64", stream_url as "stream_url!: String"
                   FROM series_episodes WHERE source_id = ? AND episode_key IS NULL"#,
                source_id,
            )
            .fetch_all(&mut *tx)
            .await?;
            for row in rows {
                let key = episode_binding_key(&row.stream_url);
                sqlx::query!(
                    "UPDATE series_episodes SET episode_key = ? WHERE id = ?",
                    key,
                    row.id,
                )
                .execute(&mut *tx)
                .await?;
            }
            tx.commit().await?;
        }
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        // `WHERE excluded.watched_at > …` keeps the most recent record per
        // episode, whatever the insert order.
        sqlx::query!(
            r#"INSERT INTO episode_watch_state
                   (series_entity_id, episode_key, season, episode, position_sec, duration_sec,
                    watched_at, completed, caption_mode)
               SELECT b.entity_id, e.episode_key, e.season, e.episode, wh.position_sec,
                      wh.duration_sec, wh.watched_at, wh.completed, wh.caption_mode
               FROM watch_history wh
               JOIN series_episodes e ON wh.media_kind = 'episode' AND e.id = wh.media_id
               JOIN series_bindings b
                 ON b.source_id = e.source_id AND b.series_title = e.series_title
               WHERE e.episode_key IS NOT NULL
               ORDER BY wh.watched_at DESC
               ON CONFLICT(series_entity_id, episode_key) DO UPDATE SET
                   season       = excluded.season,
                   episode      = excluded.episode,
                   position_sec = excluded.position_sec,
                   duration_sec = excluded.duration_sec,
                   watched_at   = excluded.watched_at,
                   completed    = excluded.completed,
                   caption_mode = excluded.caption_mode
               WHERE excluded.watched_at > episode_watch_state.watched_at"#,
        )
        .execute(&mut *tx)
        .await?;
        // Parked history (rows not re-fetched yet) is not seeded by its
        // series title, which another series may have taken since: it reaches
        // the entity through its episode row when re-attached.
        // Progress an earlier build seeded from parked history by title has no
        // coordinates and its parked original still exists: drop it, so the
        // re-attach seeds it onto the right entity.
        sqlx::query!(
            r#"DELETE FROM episode_watch_state
               WHERE season IS NULL
                 AND EXISTS (SELECT 1 FROM pending_episode_history p
                             WHERE p.episode_key = episode_watch_state.episode_key)"#,
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Snapshot resume state for a source's `vod`/`live`/`episode` media,
    /// keyed by `stream_url`, so refresh can restore it onto the new rows.
    pub async fn snapshot_for_source_tx(
        tx: &mut Transaction<'_, Sqlite>,
        source_id: i64,
    ) -> Result<Vec<WatchSnapshot>, StorageError> {
        let rows = sqlx::query!(
            r#"SELECT
                wh.media_kind   as "media_kind!: String",
                wh.position_sec as "position_sec!: f64",
                wh.duration_sec as "duration_sec?: f64",
                wh.completed    as "completed!: i64",
                wh.watched_at   as "watched_at!: i64",
                wh.caption_mode as "caption_mode?: String",
                COALESCE(v.stream_url, c.stream_url, e.stream_url) as "stream_url!: String",
                e.series_title  as "series_title?: String"
               FROM watch_history wh
               LEFT JOIN vod_items v ON wh.media_kind = 'vod'  AND v.id = wh.media_id AND v.source_id = ?
               LEFT JOIN channels  c ON wh.media_kind = 'live' AND c.id = wh.media_id AND c.source_id = ?
               LEFT JOIN series_episodes e
                 ON wh.media_kind = 'episode' AND e.id = wh.media_id AND e.source_id = ?
               WHERE v.id IS NOT NULL OR c.id IS NOT NULL OR e.id IS NOT NULL"#,
            source_id,
            source_id,
            source_id,
        )
        .fetch_all(&mut **tx)
        .await?;
        Ok(rows
            .into_iter()
            .map(|r| WatchSnapshot {
                media_kind: r.media_kind,
                stream_url: r.stream_url,
                series_title: r.series_title,
                position_sec: r.position_sec,
                duration_sec: r.duration_sec,
                completed: r.completed != 0,
                watched_at: r.watched_at,
                caption_mode: r.caption_mode,
            })
            .collect())
    }

    /// Series renamed by a refresh, detected through watched episodes whose
    /// stream URL came back under another series title: `(old, new)` pairs,
    /// each once. Run after the refreshed rows are inserted.
    pub async fn episode_series_renames_tx(
        tx: &mut Transaction<'_, Sqlite>,
        source_id: i64,
        rows: &[WatchSnapshot],
    ) -> Result<Vec<(String, String)>, StorageError> {
        let mut renames: Vec<(String, String)> = Vec::new();
        for r in rows.iter().filter(|r| r.media_kind == "episode") {
            let Some(old) = r.series_title.as_deref() else {
                continue;
            };
            let Some(new) = sqlx::query_scalar!(
                r#"SELECT series_title as "t!: String" FROM series_episodes
                   WHERE source_id = ? AND stream_url = ? LIMIT 1"#,
                source_id,
                r.stream_url,
            )
            .fetch_optional(&mut **tx)
            .await?
            else {
                continue;
            };
            if new != old && !renames.iter().any(|(o, n)| o == old && *n == new) {
                renames.push((old.to_string(), new));
            }
        }
        Ok(renames)
    }

    /// Delete a source's `watch_history` rows (vod/live/episode) ahead of a
    /// re-import. Must run while the media rows still exist (the subqueries
    /// resolve `media_id`); take [`Self::snapshot_for_source_tx`] first.
    pub async fn delete_for_source_media_tx(
        tx: &mut Transaction<'_, Sqlite>,
        source_id: i64,
    ) -> Result<(), StorageError> {
        sqlx::query!(
            r#"DELETE FROM watch_history
               WHERE (media_kind = 'vod'     AND media_id IN (SELECT id FROM vod_items       WHERE source_id = ?))
                  OR (media_kind = 'live'    AND media_id IN (SELECT id FROM channels        WHERE source_id = ?))
                  OR (media_kind = 'episode' AND media_id IN (SELECT id FROM series_episodes WHERE source_id = ?))"#,
            source_id,
            source_id,
            source_id,
        )
        .execute(&mut **tx)
        .await?;
        Ok(())
    }

    /// Re-insert snapshot rows, resolving the new `media_id` from the
    /// re-imported row with the same `stream_url`. Movie/live rows whose URL
    /// no longer exists (removed upstream) are skipped. An episode whose row is
    /// not back yet is parked under its durable key and re-attached when the
    /// series' episodes are re-fetched ([`Self::reattach_pending_episodes_tx`]).
    pub async fn restore_tx(
        tx: &mut Transaction<'_, Sqlite>,
        source_id: i64,
        rows: &[WatchSnapshot],
    ) -> Result<(), StorageError> {
        for r in rows {
            let new_id: Option<i64> = match r.media_kind.as_str() {
                "vod" => sqlx::query_scalar!(
                    "SELECT id FROM vod_items WHERE source_id = ? AND stream_url = ? LIMIT 1",
                    source_id,
                    r.stream_url,
                )
                .fetch_optional(&mut **tx)
                .await?
                .flatten(),
                "live" => sqlx::query_scalar!(
                    "SELECT id FROM channels WHERE source_id = ? AND stream_url = ? LIMIT 1",
                    source_id,
                    r.stream_url,
                )
                .fetch_optional(&mut **tx)
                .await?
                .flatten(),
                "episode" => sqlx::query_scalar!(
                    "SELECT id FROM series_episodes WHERE source_id = ? AND stream_url = ? LIMIT 1",
                    source_id,
                    r.stream_url,
                )
                .fetch_optional(&mut **tx)
                .await?
                .flatten(),
                _ => None,
            };
            let Some(media_id) = new_id else {
                if r.media_kind == "episode" {
                    Self::park_episode_tx(tx, source_id, r).await?;
                }
                continue;
            };
            let completed_flag: i64 = if r.completed { 1 } else { 0 };
            sqlx::query!(
                r#"INSERT INTO watch_history (media_kind, media_id, position_sec, duration_sec, watched_at, completed, caption_mode)
                   VALUES (?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(media_kind, media_id) DO UPDATE SET
                       position_sec = excluded.position_sec,
                       duration_sec = excluded.duration_sec,
                       watched_at   = excluded.watched_at,
                       completed    = excluded.completed,
                       caption_mode = excluded.caption_mode"#,
                r.media_kind,
                media_id,
                r.position_sec,
                r.duration_sec,
                r.watched_at,
                completed_flag,
                r.caption_mode,
            )
            .execute(&mut **tx)
            .await?;
        }
        Ok(())
    }

    async fn park_episode_tx(
        tx: &mut Transaction<'_, Sqlite>,
        source_id: i64,
        r: &WatchSnapshot,
    ) -> Result<(), StorageError> {
        let key = episode_binding_key(&r.stream_url);
        let series = r.series_title.as_deref().unwrap_or("");
        let completed: i64 = r.completed.into();
        sqlx::query!(
            r#"INSERT INTO pending_episode_history
                   (source_id, episode_key, series_title, position_sec, duration_sec,
                    watched_at, completed, caption_mode)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(source_id, episode_key) DO UPDATE SET
                   series_title = excluded.series_title,
                   position_sec = excluded.position_sec,
                   duration_sec = excluded.duration_sec,
                   watched_at   = excluded.watched_at,
                   completed    = excluded.completed,
                   caption_mode = excluded.caption_mode
               WHERE excluded.watched_at >= pending_episode_history.watched_at"#,
            source_id,
            key,
            series,
            r.position_sec,
            r.duration_sec,
            r.watched_at,
            completed,
            r.caption_mode,
        )
        .execute(&mut **tx)
        .await?;
        Ok(())
    }

    /// Re-attach parked episode history to freshly inserted episode rows
    /// (`(row id, stream_url)`), matching on the durable episode key. A newer
    /// history row for the episode (watched since) is never overwritten.
    pub async fn reattach_pending_episodes_tx(
        tx: &mut Transaction<'_, Sqlite>,
        source_id: i64,
        episodes: &[(i64, String)],
    ) -> Result<u64, StorageError> {
        let mut attached = 0;
        for (media_id, stream_url) in episodes {
            let key = episode_binding_key(stream_url);
            let Some(p) = sqlx::query!(
                r#"SELECT position_sec as "position_sec!: f64",
                          duration_sec as "duration_sec?: f64",
                          watched_at as "watched_at!: i64",
                          completed as "completed!: i64",
                          caption_mode as "caption_mode?: String"
                   FROM pending_episode_history WHERE source_id = ? AND episode_key = ?"#,
                source_id,
                key,
            )
            .fetch_optional(&mut **tx)
            .await?
            else {
                continue;
            };
            sqlx::query!(
                r#"INSERT INTO watch_history
                       (media_kind, media_id, position_sec, duration_sec, watched_at, completed, caption_mode)
                   VALUES ('episode', ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(media_kind, media_id) DO UPDATE SET
                       position_sec = excluded.position_sec,
                       duration_sec = excluded.duration_sec,
                       watched_at   = excluded.watched_at,
                       completed    = excluded.completed,
                       caption_mode = excluded.caption_mode
                   WHERE excluded.watched_at > watch_history.watched_at"#,
                media_id,
                p.position_sec,
                p.duration_sec,
                p.watched_at,
                p.completed,
                p.caption_mode,
            )
            .execute(&mut **tx)
            .await?;
            Self::seed_episode_state_tx(
                tx,
                *media_id,
                p.position_sec,
                p.duration_sec,
                p.completed != 0,
                p.caption_mode.as_deref(),
                p.watched_at,
            )
            .await?;
            sqlx::query!(
                "DELETE FROM pending_episode_history WHERE source_id = ? AND episode_key = ?",
                source_id,
                key,
            )
            .execute(&mut **tx)
            .await?;
            attached += 1;
        }
        Ok(attached)
    }

    /// Re-attach any parked episode history of a source to its current
    /// episode rows. Cheap no-op when nothing is parked (the common case).
    pub async fn reattach_pending_for_source_tx(
        tx: &mut Transaction<'_, Sqlite>,
        source_id: i64,
    ) -> Result<u64, StorageError> {
        let pending = sqlx::query_scalar!(
            r#"SELECT COUNT(*) as "n!: i64" FROM pending_episode_history WHERE source_id = ?"#,
            source_id,
        )
        .fetch_one(&mut **tx)
        .await?;
        if pending == 0 {
            return Ok(0);
        }
        let rows: Vec<(i64, String)> = sqlx::query!(
            r#"SELECT id as "id!: i64", stream_url as "stream_url!: String"
               FROM series_episodes WHERE source_id = ? AND season > 0"#,
            source_id,
        )
        .fetch_all(&mut **tx)
        .await?
        .into_iter()
        .map(|r| (r.id, r.stream_url))
        .collect();
        Self::reattach_pending_episodes_tx(tx, source_id, &rows).await
    }

    /// Series of a source (by current title) with episode progress whose
    /// episode rows aren't listed — after a refresh an Xtream series only has
    /// its catalog sentinel until opened — most recent first: the ones worth
    /// re-fetching so Continue Watching refills. Follows the series entity,
    /// so a series the provider renamed is re-fetched under its new title.
    pub async fn series_with_pending_episodes(
        &self,
        source_id: i64,
        limit: i64,
    ) -> Result<Vec<String>, StorageError> {
        let rows = sqlx::query_scalar!(
            r#"SELECT title as "t!: String" FROM (
                   SELECT b.series_title AS title, s.watched_at AS at
                   FROM episode_watch_state s
                   JOIN series_bindings b ON b.entity_id = s.series_entity_id
                   WHERE b.source_id = ?1 AND b.series_title IS NOT NULL
                     AND NOT EXISTS (
                       SELECT 1 FROM series_episodes e
                       WHERE e.source_id = b.source_id AND e.series_title = b.series_title
                         AND e.episode_key = s.episode_key)
                   UNION ALL
                   -- Legacy parked history, re-attached when its rows return.
                   SELECT p.series_title, p.watched_at
                   FROM pending_episode_history p
                   WHERE p.source_id = ?1
               ) pending
               -- Only series still listed by their catalog sentinel alone: a
               -- series already fetched (or M3U) can't bring an orphan back.
               WHERE EXISTS (
                   SELECT 1 FROM series_episodes e
                   WHERE e.source_id = ?1 AND e.series_title = pending.title
                     AND e.stream_url LIKE 'xtream://series/%')
               GROUP BY title
               ORDER BY MAX(at) DESC
               LIMIT ?2"#,
            source_id,
            limit,
        )
        .fetch_all(self.pool)
        .await?;
        Ok(rows)
    }

    /// Returns the latest position for a (kind, id) - used when opening the
    /// player to seek to the resume point. `None` if the user never started
    /// the item, or if they previously marked it completed.
    pub async fn resume_position(
        &self,
        media_kind: &str,
        media_id: i64,
    ) -> Result<Option<ResumePosition>, StorageError> {
        if media_kind == "vod" {
            let mut conn = self.pool.acquire().await?;
            let entity = CanonicalRepository::entity_for_vod_conn(&mut conn, media_id).await?;
            if let Some(entity) = entity {
                let state = CanonicalRepository::resume_conn(&mut conn, &entity).await?;
                return Ok(state.map(|s| ResumePosition {
                    position_sec: s.position_sec,
                    duration_sec: s.duration_sec,
                    completed: s.completed,
                }));
            }
        }
        if media_kind == "episode" {
            let mut conn = self.pool.acquire().await?;
            if let Some(id) = Self::episode_identity_conn(&mut conn, media_id).await? {
                let row = sqlx::query!(
                    r#"SELECT position_sec as "position_sec!: f64",
                              duration_sec as "duration_sec?: f64",
                              completed as "completed!: i64"
                       FROM episode_watch_state
                       WHERE series_entity_id = ? AND episode_key = ?"#,
                    id.series_entity,
                    id.episode_key,
                )
                .fetch_optional(&mut *conn)
                .await?;
                if let Some(r) = row {
                    return Ok(Some(ResumePosition {
                        position_sec: r.position_sec,
                        duration_sec: r.duration_sec,
                        completed: r.completed != 0,
                    }));
                }
                // No entity state yet (written before the series was bound):
                // the legacy row below still knows.
            }
        }
        let row = sqlx::query!(
            r#"SELECT
                position_sec as "position_sec!: f64",
                duration_sec as "duration_sec?: f64",
                completed    as "completed!: i64"
               FROM watch_history
               WHERE media_kind = ? AND media_id = ?
               LIMIT 1"#,
            media_kind,
            media_id,
        )
        .fetch_optional(self.pool)
        .await?;
        Ok(row.map(|r| ResumePosition {
            position_sec: r.position_sec,
            duration_sec: r.duration_sec,
            completed: r.completed != 0,
        }))
    }

    /// Continue Watching shelf across sources (the profile overview),
    /// excluding completed entries. Movies and episodes come from
    /// entity-owned progress, named by the display-title policy (TMDB title,
    /// else the parsed title); movies show through the entity's first
    /// available variant, episodes through their current row.
    pub async fn list_continue_watching(
        &self,
        limit: i64,
    ) -> Result<Vec<ContinueWatchingItem>, StorageError> {
        let rows = sqlx::query!(
            r#"
            SELECT media_kind as "media_kind!: String",
                   media_id as "media_id!: i64",
                   position_sec as "position_sec!: f64",
                   duration_sec as "duration_sec?: f64",
                   watched_at as "watched_at!: i64",
                   source_id as "source_id!: i64",
                   title as "title!: String",
                   subtitle as "subtitle?: String",
                   poster_url as "poster_url?: String"
            FROM (
                SELECT 'vod' AS media_kind, v.id AS media_id,
                       ews.position_sec, ews.duration_sec, ews.watched_at,
                       v.source_id, COALESCE(v.canonical_title, ce.title, v.name) AS title,
                       NULL AS subtitle,
                       v.logo_url AS poster_url
                FROM entity_watch_state ews
                JOIN canonical_entities ce ON ce.id = ews.entity_id
                JOIN vod_items v ON v.id = (
                    SELECT MIN(s.vod_item_id) FROM stream_variants s
                    WHERE s.entity_id = ews.entity_id AND s.vod_item_id IS NOT NULL)
                WHERE ews.completed = 0
                  AND NOT EXISTS (SELECT 1 FROM continue_dismissals d
                                  WHERE d.kind = 'movie' AND d.target = ews.entity_id
                                    AND d.dismissed_at >= ews.watched_at)
                UNION ALL
                SELECT 'episode', e.id, s.position_sec, s.duration_sec, s.watched_at,
                       e.source_id, COALESCE(sm.canonical_title, e.series_title),
                       'S' || printf('%02d', e.season) || 'E' || printf('%02d', e.episode),
                       e.logo_url
                FROM episode_watch_state s
                JOIN series_bindings b ON b.entity_id = s.series_entity_id
                JOIN series_episodes e
                  ON e.source_id = b.source_id AND e.series_title = b.series_title
                 AND e.episode_key = s.episode_key
                LEFT JOIN series_meta sm
                  ON sm.source_id = e.source_id AND sm.series_title = e.series_title
                WHERE s.completed = 0
                  AND NOT EXISTS (SELECT 1 FROM continue_dismissals d
                                  WHERE d.kind = 'series' AND d.target = s.series_entity_id
                                    AND d.dismissed_at >= s.watched_at)
            )
            ORDER BY watched_at DESC
            LIMIT ?
            "#,
            limit,
        )
        .fetch_all(self.pool)
        .await?;

        Ok(rows
            .into_iter()
            .map(|r| ContinueWatchingItem {
                media_kind: r.media_kind,
                media_id: r.media_id,
                source_id: r.source_id,
                title: r.title,
                subtitle: r.subtitle,
                poster_url: r.poster_url,
                position_sec: r.position_sec,
                duration_sec: r.duration_sec,
                watched_at: r.watched_at,
                ..ContinueWatchingItem::default()
            })
            .collect())
    }

    /// Where a series continues: its latest unfinished episode, or the one
    /// after its latest finished episode (`up_next`). `None` when nothing was
    /// watched or the last watched episode was the final one.
    pub async fn series_resume(
        &self,
        source_id: i64,
        series_title: &str,
    ) -> Result<Option<ContinueWatchingItem>, StorageError> {
        Ok(self
            .continue_series(source_id, Some(series_title), 1)
            .await?
            .into_iter()
            .next())
    }

    /// Progress of a series' episodes by episode row id:
    /// `(position_sec, duration_sec, completed)`.
    pub async fn episode_progress(
        &self,
        source_id: i64,
        series_title: &str,
    ) -> Result<std::collections::HashMap<i64, (f64, Option<f64>, bool)>, StorageError> {
        let rows = sqlx::query!(
            r#"SELECT e.id as "id!: i64", s.position_sec as "position_sec!: f64",
                      s.duration_sec as "duration_sec?: f64", s.completed as "completed!: i64"
               FROM series_episodes e
               JOIN series_bindings b
                 ON b.source_id = e.source_id AND b.series_title = e.series_title
               JOIN episode_watch_state s
                 ON s.series_entity_id = b.entity_id AND s.episode_key = e.episode_key
               WHERE e.source_id = ? AND e.series_title = ?"#,
            source_id,
            series_title
        )
        .fetch_all(self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|r| (r.id, (r.position_sec, r.duration_sec, r.completed != 0)))
            .collect())
    }

    /// Remove what `media_kind`/`media_id` plays from Continue Watching: the
    /// movie, the whole series (for an episode) or the channel. Progress and
    /// history are kept; the title returns once it is watched again.
    /// Returns false when the media is unknown.
    pub async fn dismiss_continue(
        &self,
        media_kind: &str,
        media_id: i64,
    ) -> Result<bool, StorageError> {
        let target = match media_kind {
            "vod" => sqlx::query_scalar!(
                r#"SELECT entity_id as "entity_id!: String" FROM stream_variants
                   WHERE vod_item_id = ? LIMIT 1"#,
                media_id
            )
            .fetch_optional(self.pool)
            .await?
            .map(|id| ("movie", id)),
            "episode" => sqlx::query_scalar!(
                r#"SELECT b.entity_id as "entity_id!: String"
                   FROM series_episodes e
                   JOIN series_bindings b
                     ON b.source_id = e.source_id AND b.series_title = e.series_title
                   WHERE e.id = ? LIMIT 1"#,
                media_id
            )
            .fetch_optional(self.pool)
            .await?
            .map(|id| ("series", id)),
            "live" => Some(("live", media_id.to_string())),
            _ => None,
        };
        let Some((kind, target)) = target else {
            return Ok(false);
        };
        let now = now_ts();
        sqlx::query!(
            "INSERT INTO continue_dismissals (kind, target, dismissed_at) VALUES (?, ?, ?)
             ON CONFLICT(kind, target) DO UPDATE SET dismissed_at = excluded.dismissed_at",
            kind,
            target,
            now
        )
        .execute(self.pool)
        .await?;
        Ok(true)
    }

    /// The Continue Watching rail of one browse tab in one source.
    pub async fn continue_watching_section(
        &self,
        section: ContinueSection,
        source_id: i64,
        limit: i64,
    ) -> Result<Vec<ContinueWatchingItem>, StorageError> {
        match section {
            ContinueSection::Movies => self.continue_movies(source_id, limit).await,
            ContinueSection::Series => self.continue_series(source_id, None, limit).await,
            ContinueSection::Live => self.recent_channels(source_id, limit).await,
        }
    }

    /// Unfinished canonical movies with a variant in the source, newest first,
    /// under their display title and a wide image when there is one.
    async fn continue_movies(
        &self,
        source_id: i64,
        limit: i64,
    ) -> Result<Vec<ContinueWatchingItem>, StorageError> {
        let rows = sqlx::query!(
            r#"SELECT e.id as "entity_id!: String",
                      v.id as "media_id!: i64",
                      ews.position_sec as "position_sec!: f64",
                      ews.duration_sec as "duration_sec?: f64",
                      ews.watched_at as "watched_at!: i64",
                      COALESCE(v.canonical_title, e.title, v.name) as "title!: String",
                      COALESCE(v.backdrop_url, v.poster_url, v.logo_url) as "poster_url?: String"
               FROM entity_watch_state ews
               JOIN canonical_entities e ON e.id = ews.entity_id
               JOIN vod_items v ON v.id = (
                   SELECT MIN(s.vod_item_id) FROM stream_variants s
                   WHERE s.entity_id = ews.entity_id AND s.source_id = ?
                     AND s.vod_item_id IS NOT NULL)
               WHERE ews.completed = 0
                 AND NOT EXISTS (SELECT 1 FROM continue_dismissals d
                                 WHERE d.kind = 'movie' AND d.target = ews.entity_id
                                   AND d.dismissed_at >= ews.watched_at)
               ORDER BY ews.watched_at DESC
               LIMIT ?"#,
            source_id,
            limit,
        )
        .fetch_all(self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|r| ContinueWatchingItem {
                media_kind: "vod".into(),
                media_id: r.media_id,
                source_id,
                title: r.title,
                poster_url: r.poster_url,
                position_sec: r.position_sec,
                duration_sec: r.duration_sec,
                watched_at: r.watched_at,
                entity_id: Some(r.entity_id),
                ..ContinueWatchingItem::default()
            })
            .collect())
    }

    /// One card per series: the most recently watched episode when it is
    /// unfinished, otherwise the next episode after it ("Up next"). A series
    /// whose last watched episode was its final one is done and left out.
    async fn continue_series(
        &self,
        source_id: i64,
        series: Option<&str>,
        limit: i64,
    ) -> Result<Vec<ContinueWatchingItem>, StorageError> {
        // Entity-owned progress, newest first; the episode's current row (if
        // listed) gives the playable id. A series' entity decides one card.
        let rows = sqlx::query!(
            r#"SELECT s.series_entity_id as "entity_id!: String",
                      e.id as "id?: i64",
                      b.series_title as "series_title!: String",
                      COALESCE(e.season, s.season) as "season?: i64",
                      COALESCE(e.episode, s.episode) as "episode?: i64",
                      e.numbering as "numbering?: String",
                      e.episode_title,
                      e.logo_url,
                      s.position_sec as "position_sec!: f64",
                      s.duration_sec as "duration_sec?: f64",
                      s.watched_at as "watched_at!: i64",
                      s.completed as "completed!: i64",
                      sm.canonical_title as "canonical_title?: String",
                      sm.backdrop_url as "backdrop_url?: String",
                      sm.poster_url as "series_poster?: String"
               FROM episode_watch_state s
               JOIN series_bindings b ON b.entity_id = s.series_entity_id
               LEFT JOIN series_episodes e
                 ON e.source_id = b.source_id AND e.series_title = b.series_title
                AND e.episode_key = s.episode_key
               LEFT JOIN series_meta sm
                 ON sm.source_id = b.source_id AND sm.series_title = b.series_title
               WHERE b.source_id = ? AND b.series_title IS NOT NULL
                 AND (? IS NULL OR b.series_title = ?)
                 AND NOT EXISTS (SELECT 1 FROM continue_dismissals d
                                 WHERE d.kind = 'series' AND d.target = s.series_entity_id
                                   AND d.dismissed_at >= s.watched_at)
               ORDER BY s.watched_at DESC, COALESCE(e.season, s.season) DESC,
                        COALESCE(e.episode, s.episode) DESC"#,
            source_id,
            series,
            series,
        )
        .fetch_all(self.pool)
        .await?;

        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for r in rows {
            // The latest episode that can be placed decides the series' card;
            // an entry whose episode isn't listed (removed, or not re-fetched
            // yet) gives way to the next most recent one.
            if seen.contains(&r.entity_id) {
                continue;
            }
            let title = nova_core::naming::display_title(nova_core::naming::DisplayNameSources {
                user: None,
                trusted_metadata: r.canonical_title.as_deref(),
                parsed: Some(&r.series_title),
                raw: &r.series_title,
            });
            let series_art = r.backdrop_url.clone().or(r.series_poster.clone());
            let mut item = ContinueWatchingItem {
                media_kind: "episode".into(),
                source_id,
                title,
                watched_at: r.watched_at,
                series_title: Some(r.series_title.clone()),
                ..ContinueWatchingItem::default()
            };
            if r.completed == 0 {
                // Its row isn't listed until the series is re-fetched.
                let Some(id) = r.id else {
                    continue;
                };
                seen.insert(r.entity_id.clone());
                item.media_id = id;
                item.position_sec = r.position_sec;
                item.duration_sec = r.duration_sec;
                item.season = r.season;
                item.episode = r.episode;
                item.numbering = r.numbering.as_deref().map(EpisodeNumberingKind::from_db);
                item.episode_title = r.episode_title;
                item.poster_url = r.logo_url.or(series_art);
            } else {
                let (Some(season), Some(episode)) = (r.season, r.episode) else {
                    continue; // position unknown until the series is re-fetched
                };
                // A finished episode with a known position decides the card,
                // even when nothing follows it (the series is done).
                seen.insert(r.entity_id.clone());
                let Some(next) = sqlx::query!(
                    r#"SELECT id as "id!: i64", season as "season!: i64",
                              episode as "episode!: i64", numbering as "numbering!: String",
                              episode_title, logo_url
                       FROM series_episodes
                       WHERE source_id = ? AND series_title = ?
                         AND (season > ? OR (season = ? AND episode > ?))
                       ORDER BY season, episode
                       LIMIT 1"#,
                    source_id,
                    r.series_title,
                    season,
                    season,
                    episode,
                )
                .fetch_optional(self.pool)
                .await?
                else {
                    continue; // finished the series
                };
                item.media_id = next.id;
                item.season = Some(next.season);
                item.episode = Some(next.episode);
                item.numbering = Some(EpisodeNumberingKind::from_db(&next.numbering));
                item.episode_title = next.episode_title;
                item.poster_url = next.logo_url.or(series_art);
                item.up_next = true;
            }
            out.push(item);
            if out.len() as i64 >= limit {
                break;
            }
        }
        Ok(out)
    }

    /// Channels of the source watched most recently (live has no progress).
    /// The logo follows the channel read path's fallbacks (provider, EPG,
    /// directory).
    async fn recent_channels(
        &self,
        source_id: i64,
        limit: i64,
    ) -> Result<Vec<ContinueWatchingItem>, StorageError> {
        let rows = sqlx::query!(
            r#"SELECT c.id as "id!: i64",
                      c.name as "name!: String",
                      COALESCE((SELECT d.url FROM directory_channel_logos d
                                WHERE d.source_id = c.source_id
                                  AND d.channel_key = COALESCE(lower(NULLIF(c.tvg_id, '')),
                                                               'name:' || lower(c.name))
                                  AND d.confidence_bp >= 9000),
                               NULLIF(c.logo_url, ''),
                               (SELECT l.url FROM epg_channel_logos l
                                WHERE l.source_id = c.source_id
                                  AND l.channel_key = lower(c.tvg_id)
                                ORDER BY l.updated_at DESC LIMIT 1),
                               (SELECT d.url FROM directory_channel_logos d
                                WHERE d.source_id = c.source_id
                                  AND d.channel_key = COALESCE(lower(NULLIF(c.tvg_id, '')),
                                                               'name:' || lower(c.name))))
                          as "logo_url?: String",
                      wh.watched_at as "watched_at!: i64"
               FROM watch_history wh
               JOIN channels c ON c.id = wh.media_id
               WHERE wh.media_kind = 'live' AND c.source_id = ?
                 AND NOT EXISTS (SELECT 1 FROM continue_dismissals d
                                 WHERE d.kind = 'live' AND d.target = CAST(c.id AS TEXT)
                                   AND d.dismissed_at >= wh.watched_at)
               ORDER BY wh.watched_at DESC
               LIMIT ?"#,
            source_id,
            limit,
        )
        .fetch_all(self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|r| ContinueWatchingItem {
                media_kind: "live".into(),
                media_id: r.id,
                source_id,
                title: r.name,
                poster_url: r.logo_url,
                watched_at: r.watched_at,
                ..ContinueWatchingItem::default()
            })
            .collect())
    }
}
