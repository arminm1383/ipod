-- Preserve original album-artist evidence independently of the inferred album grouping.
ALTER TABLE songs ADD COLUMN album_artist_tag TEXT;
ALTER TABLE songs ADD COLUMN album_artist_checked INTEGER NOT NULL DEFAULT 0 CHECK(album_artist_checked IN (0, 1));
-- Retain redirects for live frontend views when a provisional album is consolidated.
CREATE TABLE album_redirects (
    alias_id TEXT PRIMARY KEY NOT NULL,
    album_id TEXT NOT NULL REFERENCES albums(album_id) ON DELETE CASCADE
);
CREATE INDEX album_redirects_target ON album_redirects(album_id);
