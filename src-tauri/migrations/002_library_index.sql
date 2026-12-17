-- A covering metadata index keeps startup off the large song/audio overflow pages.
-- The expression stores cover availability without copying artwork bytes.
CREATE INDEX songs_library ON songs (
    song_id, name, artist_id, album_id, filename, duration,
    disc_number, track_number, (artwork IS NOT NULL)
);
