-- "Remove from Continue Watching" hides a title without forgetting what was
-- watched (episode progress and history stay). The title comes back once it
-- is watched again after it was removed.
--   kind 'movie':  target is the canonical movie entity id
--   kind 'series': target is the series entity id
--   kind 'live':   target is the channel id
CREATE TABLE IF NOT EXISTS continue_dismissals (
    kind          TEXT    NOT NULL,
    target        TEXT    NOT NULL,
    dismissed_at  INTEGER NOT NULL,
    PRIMARY KEY (kind, target)
) WITHOUT ROWID;
