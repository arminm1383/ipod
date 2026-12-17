"""Read-only database verification; runs only after the timed app is closed."""
import hashlib
from contextlib import closing
import sqlite3
import uuid


def verify_database(path, expected):
    with closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)) as connection:
        return _verify(connection, expected)


def _verify(connection, expected):
    errors = []
    integrity = [row[0] for row in connection.execute('PRAGMA integrity_check')]
    foreign_keys = connection.execute('PRAGMA foreign_key_check').fetchall()
    if integrity != ['ok'] or foreign_keys:
        errors.append('SQLite integrity/foreign-key checks failed')
    rows = connection.execute('''SELECT s.song_id, s.filename, s.name, ar.name, al.name, aa.name,
        s.disc_number, s.track_number, s.audio, s.artwork, s.artwork_mime, s.file_hash, s.duration
        FROM songs s JOIN artists ar ON ar.artist_id=s.artist_id
        JOIN albums al ON al.album_id=s.album_id JOIN artists aa ON aa.artist_id=al.artist_id''')
    count = connection.execute('SELECT COUNT(*) FROM songs').fetchone()[0]
    artists = connection.execute('SELECT COUNT(*) FROM artists').fetchone()[0]
    albums = connection.execute('SELECT COUNT(*) FROM albums').fetchone()[0]
    album_ids = sorted(row[0] for row in connection.execute('SELECT album_id FROM albums'))
    if count != len(expected):
        errors.append(f'Expected {len(expected)} songs, found {count}')
    if artists != len({song['artist'] for song in expected}) or albums != len({song['album'] for song in expected}):
        errors.append('Unexpected artist/album count')
    expected_by_name = {song['filename']: song for song in expected}
    ids = []
    seen = set()
    joined_count = 0
    for row in rows:
        joined_count += 1
        song_id, filename, title, artist, album, album_artist, disc, track, audio, art, mime, file_hash, duration = row
        ids.append(song_id)
        try:
            if uuid.UUID(song_id).version != 4:
                raise ValueError()
        except ValueError:
            errors.append(f'{filename}: SongID is not UUIDv4')
        wanted = expected_by_name.get(filename)
        if wanted is None or filename in seen:
            errors.append(f'Unexpected/duplicate filename: {filename}')
            continue
        seen.add(filename)
        actual_hash = hashlib.sha256(audio).hexdigest()
        if actual_hash != wanted['sha256'] or file_hash != wanted['sha256'] or len(audio) != wanted['size']:
            errors.append(f'{filename}: audio/hash mismatch')
        if (title, artist, album, album_artist, disc, track) != (wanted['title'], wanted['artist'], wanted['album'], wanted['albumArtist'], wanted['discNumber'], wanted['trackNumber']):
            errors.append(f'{filename}: metadata mismatch')
        if wanted.get('durationSeconds') is not None and abs(duration - wanted['durationSeconds']) > 1:
            errors.append(f'{filename}: duration mismatch')
        art_hash = hashlib.sha256(art).hexdigest() if art is not None else None
        if art_hash != wanted['artworkSha256'] or (art is not None and mime != 'image/jpeg'):
            errors.append(f'{filename}: artwork mismatch')
    if joined_count != count:
        errors.append(f'Expected {count} joined song rows, found {joined_count}')
    if len(set(ids)) != len(ids) or seen != set(expected_by_name):
        errors.append('Song IDs or filename coverage mismatch')
    return {'passed': not errors, 'errors': errors, 'songCount': count, 'artistCount': artists,
            'albumCount': albums, 'songIds': sorted(ids), 'albumIds': album_ids, 'integrity': integrity,
            'foreignKeyViolations': foreign_keys}
