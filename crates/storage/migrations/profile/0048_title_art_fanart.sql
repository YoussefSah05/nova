-- fanart.tv fills title art TMDB lacks (a logo, or a text-free backdrop).
-- `fanart_checked` records that fanart.tv was consulted for this row, so a
-- title is asked once; a row stored before a fanart.tv key was added (0) is
-- completed the next time the title is shown.
ALTER TABLE tmdb_title_art ADD COLUMN fanart_checked INTEGER NOT NULL DEFAULT 0;
