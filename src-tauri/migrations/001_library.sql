CREATE TABLE artists (
    artist_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL UNIQUE
);
CREATE TABLE albums (
    album_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    artist_id TEXT NOT NULL REFERENCES artists(artist_id) ON DELETE RESTRICT,
    UNIQUE (normalized_name, artist_id)
);
CREATE INDEX albums_artist_id ON albums(artist_id);
CREATE TABLE songs (
    song_id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    artist_id TEXT NOT NULL REFERENCES artists(artist_id) ON DELETE RESTRICT,
    album_id TEXT NOT NULL REFERENCES albums(album_id) ON DELETE RESTRICT,
    file_hash TEXT NOT NULL UNIQUE CHECK(length(file_hash) = 64),
    filename TEXT NOT NULL,
    audio BLOB NOT NULL CHECK(length(audio) > 0),
    duration REAL NOT NULL CHECK(duration >= 0),
    disc_number INTEGER,
    track_number INTEGER,
    artwork BLOB,
    artwork_mime TEXT,
    CHECK ((artwork IS NULL AND artwork_mime IS NULL)
        OR (artwork IS NOT NULL AND artwork_mime IS NOT NULL))
);
CREATE INDEX songs_artist_id ON songs(artist_id);
CREATE INDEX songs_album_id ON songs(album_id);
