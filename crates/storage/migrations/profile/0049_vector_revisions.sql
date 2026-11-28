-- A revision per search-vector table, bumped by every insert, update and
-- delete, so the app can keep search vectors in memory and know exactly when
-- they are stale. Row counts are not a revision: a refresh or re-enrichment
-- can replace every vector at the same count. Rows deleted with their
-- channel or film (0020's triggers) bump it too, so a reused row id never
-- meets a cached vector. Dialogue (segment) vectors share the catalog table
-- but are never cached, so they leave the catalog revision alone.
CREATE TABLE IF NOT EXISTS vector_revisions (
    name     TEXT    PRIMARY KEY CHECK (name IN ('catalog', 'series')),
    revision INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

INSERT OR IGNORE INTO vector_revisions (name, revision) VALUES ('catalog', 0), ('series', 0);

CREATE TRIGGER IF NOT EXISTS trg_catalog_embeddings_revision_insert
AFTER INSERT ON catalog_embeddings
WHEN NEW.content_kind IN ('movie', 'live')
BEGIN
    UPDATE vector_revisions SET revision = revision + 1 WHERE name = 'catalog';
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_embeddings_revision_update
AFTER UPDATE ON catalog_embeddings
WHEN OLD.content_kind IN ('movie', 'live') OR NEW.content_kind IN ('movie', 'live')
BEGIN
    UPDATE vector_revisions SET revision = revision + 1 WHERE name = 'catalog';
END;

CREATE TRIGGER IF NOT EXISTS trg_catalog_embeddings_revision_delete
AFTER DELETE ON catalog_embeddings
WHEN OLD.content_kind IN ('movie', 'live')
BEGIN
    UPDATE vector_revisions SET revision = revision + 1 WHERE name = 'catalog';
END;

CREATE TRIGGER IF NOT EXISTS trg_series_embeddings_revision_insert
AFTER INSERT ON series_embeddings
BEGIN
    UPDATE vector_revisions SET revision = revision + 1 WHERE name = 'series';
END;

CREATE TRIGGER IF NOT EXISTS trg_series_embeddings_revision_update
AFTER UPDATE ON series_embeddings
BEGIN
    UPDATE vector_revisions SET revision = revision + 1 WHERE name = 'series';
END;

CREATE TRIGGER IF NOT EXISTS trg_series_embeddings_revision_delete
AFTER DELETE ON series_embeddings
BEGIN
    UPDATE vector_revisions SET revision = revision + 1 WHERE name = 'series';
END;
