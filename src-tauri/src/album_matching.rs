//! Conservative local resolution: explicit tags win; guest credits require same-release evidence.
use crate::library;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumRedirect {
    pub from: String,
    pub to: String,
    pub title: String,
    pub artist: String,
}

#[derive(Clone)]
struct Album {
    id: String,
    name: String,
    artist_id: String,
    artist: String,
    songs: usize,
    solo: usize,
}

pub fn title_key(title: &str) -> String {
    // Apostrophes don't introduce a word boundary: Mama's, Mama’s and Mamas match.
    crate::database::normalize(
        &title.replace(['\'', '\u{2018}', '\u{2019}', '\u{02bc}', '\u{ff07}'], ""),
    )
}

fn albums(connection: &Connection, key: Option<&str>) -> rusqlite::Result<Vec<Album>> {
    let predicate = if key.is_some() {
        "al.normalized_name=?1"
    } else {
        "?1 IS NULL"
    };
    let mut statement = connection.prepare(&format!(
        "SELECT al.album_id, al.name, al.artist_id, ar.name,
            (SELECT COUNT(*) FROM songs s WHERE s.album_id=al.album_id),
            (SELECT COUNT(*) FROM songs s WHERE s.album_id=al.album_id AND s.artist_id=al.artist_id)
         FROM albums al JOIN artists ar ON ar.artist_id=al.artist_id
         WHERE {predicate} ORDER BY al.rowid",
    ))?;
    let result = statement
        .query_map([key], |row| {
            Ok(Album {
                id: row.get(0)?,
                name: row.get(1)?,
                artist_id: row.get(2)?,
                artist: row.get(3)?,
                songs: row.get::<_, i64>(4)? as usize,
                solo: row.get::<_, i64>(5)? as usize,
            })
        })?
        .collect();
    result
}

fn credit_candidates(credit: &str) -> Vec<String> {
    let parts: Vec<_> = credit.split('/').map(str::trim).collect();
    if parts.len() < 2 {
        return Vec::new();
    }
    // A slash is also part of names such as AC/DC and M/A/R/R/S. Do not infer these.
    if parts.iter().all(|part| {
        !part.is_empty() && part.len() <= 5 && part.chars().all(|c| c.is_ascii_uppercase())
    }) {
        return Vec::new();
    }
    let mut candidates = Vec::new();
    for start in 0..parts.len() {
        for end in start + 1..=parts.len() {
            if start == 0 && end == parts.len() {
                continue;
            }
            candidates.push(crate::database::normalize(&parts[start..end].join("/")));
        }
    }
    candidates
}

fn merge(connection: &Connection, old: &str, canonical: &str) -> rusqlite::Result<()> {
    connection.execute(
        "UPDATE songs SET album_id=?1 WHERE album_id=?2",
        params![canonical, old],
    )?;
    connection.execute(
        "UPDATE album_redirects SET album_id=?1 WHERE album_id=?2",
        params![canonical, old],
    )?;
    connection.execute(
        "INSERT INTO album_redirects(alias_id,album_id) VALUES (?1,?2)
        ON CONFLICT(alias_id) DO UPDATE SET album_id=excluded.album_id",
        params![old, canonical],
    )?;
    connection.execute("DELETE FROM albums WHERE album_id=?1", [old])?;
    Ok(())
}

fn explicit_tags_allow(
    connection: &Connection,
    album: &Album,
    canonical_artist: &str,
) -> rusqlite::Result<bool> {
    // Only ambiguous legacy guest albums need a one-time metadata read. Normal startup
    // never rescans all MP3s, and future imports persist this evidence at insert time.
    let pending: Vec<(String, String)> = {
        let mut query = connection.prepare(
            "SELECT song_id, filename FROM songs WHERE album_id=?1 AND album_artist_checked=0",
        )?;
        let rows = query
            .query_map([&album.id], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    for (id, filename) in pending {
        let bytes: Vec<u8> =
            connection.query_row("SELECT audio FROM songs WHERE song_id=?1", [&id], |row| {
                row.get(0)
            })?;
        let Ok(metadata) = library::read_mp3(&bytes, &filename) else {
            // If original tag evidence is unreadable, preserve the group rather than guess.
            return Ok(false);
        };
        connection.execute(
            "UPDATE songs SET album_artist_tag=?1, album_artist_checked=1 WHERE song_id=?2",
            params![metadata.album_artist, id],
        )?;
    }
    let tags: Vec<String> = {
        let mut query = connection.prepare("SELECT DISTINCT album_artist_tag FROM songs WHERE album_id=?1 AND album_artist_tag IS NOT NULL")?;
        let rows = query
            .query_map([&album.id], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    let canonical = crate::database::normalize(canonical_artist);
    Ok(tags
        .iter()
        .all(|tag| crate::database::normalize(tag) == canonical))
}

pub fn reconcile(connection: &Connection, key: &str) -> rusqlite::Result<()> {
    if key == title_key("Local collection") || key.is_empty() {
        return Ok(());
    }
    loop {
        let candidates = albums(connection, Some(key))?;
        let mut consolidation = None;
        for guest in &candidates {
            let prefixes = credit_candidates(&guest.artist);
            if prefixes.is_empty() {
                continue;
            }
            let parents: Vec<_> = candidates
                .iter()
                .filter(|parent| {
                    let artist = crate::database::normalize(&parent.artist);
                    parent.id != guest.id
                        && artist != "unknown artist"
                        && parent.solo >= 2
                        && parent.solo >= guest.songs.saturating_mul(2)
                        && prefixes.contains(&artist)
                })
                .collect();
            // Conflicting plausible parent artists are deliberately left separate.
            if parents.len() == 1 && explicit_tags_allow(connection, guest, &parents[0].artist)? {
                consolidation = Some((guest.id.clone(), parents[0].id.clone()));
                break;
            }
        }
        match consolidation {
            Some((old, canonical)) => merge(connection, &old, &canonical)?,
            None => break,
        }
    }
    Ok(())
}

pub fn migrate(connection: &Connection) -> rusqlite::Result<()> {
    let mut groups: BTreeMap<(String, String), Vec<Album>> = BTreeMap::new();
    for album in albums(connection, None)? {
        groups
            .entry((title_key(&album.name), album.artist_id.clone()))
            .or_default()
            .push(album);
    }
    let mut titles = BTreeSet::new();
    for ((key, _), mut group) in groups {
        // Prefer the established group, then the earliest inserted on equal counts.
        group.sort_by_key(|album| std::cmp::Reverse(album.songs));
        let canonical = &group[0];
        for duplicate in &group[1..] {
            merge(connection, &duplicate.id, &canonical.id)?;
        }
        connection.execute(
            "UPDATE albums SET normalized_name=?1 WHERE album_id=?2",
            params![key, canonical.id],
        )?;
        titles.insert(key);
    }
    for key in titles {
        reconcile(connection, &key)?;
    }
    Ok(())
}

pub fn redirects(connection: &Connection, album: &str) -> rusqlite::Result<Vec<AlbumRedirect>> {
    let mut statement = connection.prepare(
        "SELECT r.alias_id, r.album_id, al.name, ar.name FROM album_redirects r
         JOIN albums al ON al.album_id=r.album_id JOIN artists ar ON ar.artist_id=al.artist_id
         WHERE r.album_id=?1 ORDER BY r.alias_id",
    )?;
    let rows = statement
        .query_map([album], |row| {
            Ok(AlbumRedirect {
                from: row.get(0)?,
                to: row.get(1)?,
                title: row.get(2)?,
                artist: row.get(3)?,
            })
        })?
        .collect();
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::{self, import_song, load_library};
    use lofty::{
        config::WriteOptions,
        tag::{Accessor, ItemKey, Tag, TagExt, TagType},
    };
    use sha2::{Digest, Sha256};
    const MP3: &[u8] = include_bytes!("../tests/fixtures/tone.mp3");

    fn tagged(artist: &str, album: &str, explicit: Option<&str>) -> Vec<u8> {
        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_title(uuid::Uuid::new_v4().to_string());
        tag.set_artist(artist.into());
        tag.set_album(album.into());
        if let Some(explicit) = explicit {
            tag.insert_text(ItemKey::AlbumArtist, explicit.into());
        }
        let mut cursor = std::io::Cursor::new(MP3.to_vec());
        tag.save_to(&mut cursor, WriteOptions::default()).unwrap();
        cursor.into_inner()
    }
    fn connection() -> Connection {
        let mut connection = Connection::open_in_memory().unwrap();
        database::initialize(&mut connection).unwrap();
        connection
    }
    fn legacy() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .pragma_update(None, "foreign_keys", true)
            .unwrap();
        connection
            .execute_batch(include_str!("../migrations/001_library.sql"))
            .unwrap();
        connection
            .execute_batch(include_str!("../migrations/002_library_index.sql"))
            .unwrap();
        connection.pragma_update(None, "user_version", 2).unwrap();
        connection
    }
    fn artist(connection: &Connection, name: &str) -> String {
        let key = database::normalize(name);
        connection
            .execute(
                "INSERT INTO artists VALUES (?1,?2,?3) ON CONFLICT(normalized_name) DO NOTHING",
                params![uuid::Uuid::new_v4().to_string(), name, key],
            )
            .unwrap();
        connection
            .query_row(
                "SELECT artist_id FROM artists WHERE normalized_name=?1",
                [key],
                |row| row.get(0),
            )
            .unwrap()
    }
    fn legacy_song(
        connection: &Connection,
        credited: &str,
        title: &str,
        explicit: Option<&str>,
    ) -> (String, String) {
        let artist_id = artist(connection, credited);
        let album_artist = artist(connection, explicit.unwrap_or(credited));
        let key = database::normalize(title);
        connection.execute("INSERT INTO albums VALUES (?1,?2,?3,?4) ON CONFLICT(normalized_name,artist_id) DO NOTHING",
            params![uuid::Uuid::new_v4().to_string(), title, key, album_artist]).unwrap();
        let album: String = connection
            .query_row(
                "SELECT album_id FROM albums WHERE normalized_name=?1 AND artist_id=?2",
                params![key, album_artist],
                |row| row.get(0),
            )
            .unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let bytes = tagged(credited, title, explicit);
        connection.execute("INSERT INTO songs(song_id,name,artist_id,album_id,file_hash,filename,audio,duration)
            VALUES (?1,'Song',?2,?3,?4,'song.mp3',?5,1)",
            params![id,artist_id,album,format!("{:x}",Sha256::digest(&bytes)),bytes]).unwrap();
        (id, album)
    }
    fn count(connection: &Connection, table: &str) -> i64 {
        connection
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    #[test]
    fn repairs_reported_legacy_albums_preserving_ids_audio_and_guest_credits() {
        let mut connection = legacy();
        for _ in 0..18 {
            legacy_song(
                &connection,
                "Jamiroquai",
                "Emergency on Planet Earth (Remastered)",
                None,
            );
        }
        for guest in [
            "Jamiroquai/Masters At Work",
            "Jamiroquai/Snr \"Vietnam\" Demus/Jnr. Nelson",
        ] {
            legacy_song(
                &connection,
                guest,
                "Emergency on Planet Earth (Remastered)",
                None,
            );
        }
        for _ in 0..11 {
            legacy_song(&connection, "Erykah Badu", "Mama's Gun", None);
        }
        for guest in ["Erykah Badu/Roy Ayers", "Erykah Badu/Stephen Marley"] {
            legacy_song(&connection, guest, "Mama's Gun", None);
        }
        let before: Vec<(String, String, String, Vec<u8>)> = connection
            .prepare("SELECT song_id,file_hash,artist_id,audio FROM songs ORDER BY song_id")
            .unwrap()
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(count(&connection, "albums"), 6);
        database::initialize(&mut connection).unwrap();
        assert_eq!(count(&connection, "albums"), 2);
        assert_eq!(count(&connection, "songs"), 33);
        let after: Vec<(String, String, String, Vec<u8>)> = connection
            .prepare("SELECT song_id,file_hash,artist_id,audio FROM songs ORDER BY song_id")
            .unwrap()
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(before, after);
        let songs = load_library(&connection).unwrap();
        assert_eq!(
            songs
                .iter()
                .filter(|song| song.metadata.album_artist.as_deref() == Some("Jamiroquai"))
                .count(),
            20
        );
        assert_eq!(
            songs
                .iter()
                .filter(|song| song.metadata.album_artist.as_deref() == Some("Erykah Badu"))
                .count(),
            13
        );
        assert!(songs
            .iter()
            .any(|song| song.metadata.artist == "Erykah Badu/Roy Ayers"));
        assert_eq!(count(&connection, "album_redirects"), 4);
        database::initialize(&mut connection).unwrap();
        assert_eq!(count(&connection, "albums"), 2);
    }

    #[test]
    fn a_failed_legacy_repair_rolls_back_schema_and_relationship_changes() {
        let mut connection = legacy();
        legacy_song(&connection, "Example", "Album", None);
        legacy_song(&connection, "Example", "Album", None);
        legacy_song(&connection, "Example/Guest", "Album", None);
        connection.execute_batch("CREATE TRIGGER block_repair BEFORE UPDATE ON songs BEGIN SELECT RAISE(ABORT, 'test failure'); END;").unwrap();
        assert!(database::initialize(&mut connection).is_err());
        assert_eq!(count(&connection, "songs"), 3);
        assert_eq!(count(&connection, "albums"), 2);
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |row| row.get::<_, u32>(0))
                .unwrap(),
            2
        );
        let columns = connection
            .prepare("PRAGMA table_info(songs)")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(!columns.iter().any(|name| name == "album_artist_tag"));
    }

    #[test]
    fn import_order_does_not_leave_guest_albums_after_primary_artist_evidence_arrives() {
        let mut connection = connection();
        let guest = import_song(
            &mut connection,
            "guest.mp3".into(),
            tagged("Example/Guest", "Album", None),
        )
        .unwrap()
        .track;
        import_song(
            &mut connection,
            "one.mp3".into(),
            tagged("Example", "Album", None),
        )
        .unwrap();
        let result = import_song(
            &mut connection,
            "two.mp3".into(),
            tagged("Example", "Album", None),
        )
        .unwrap();
        assert_eq!(count(&connection, "albums"), 1);
        assert!(result.album_redirects.iter().any(
            |redirect| redirect.from == guest.album_id && redirect.to == result.track.album_id
        ));
        let songs = load_library(&connection).unwrap();
        assert_eq!(
            songs
                .iter()
                .find(|song| song.id == guest.id)
                .unwrap()
                .metadata
                .artist,
            "Example/Guest"
        );
        assert!(songs
            .iter()
            .all(|song| song.album_id == result.track.album_id));
        let another = import_song(
            &mut connection,
            "other.mp3".into(),
            tagged("Example/Other", "Album", None),
        )
        .unwrap();
        assert_eq!(another.track.album_id, result.track.album_id);
        assert_eq!(count(&connection, "albums"), 1);
        let reversed = import_song(
            &mut connection,
            "reverse.mp3".into(),
            tagged("Guest/Example", "Album", None),
        )
        .unwrap();
        assert_eq!(reversed.track.album_id, result.track.album_id);
        assert_eq!(reversed.track.metadata.artist, "Guest/Example");
    }

    #[test]
    fn protects_explicit_album_artists_band_slashes_editions_and_ambiguous_parents() {
        let mut connection = legacy();
        for _ in 0..4 {
            legacy_song(&connection, "Example", "Album", None);
            legacy_song(&connection, "AC", "Same title", None);
        }
        legacy_song(&connection, "Example/Guest", "Album", Some("Example/Guest"));
        legacy_song(&connection, "AC/DC", "Same title", None);
        legacy_song(&connection, "Example", "Album (Deluxe)", None);
        for _ in 0..2 {
            legacy_song(&connection, "Alice", "Shared", None);
            legacy_song(&connection, "Alice/Bob", "Shared", None);
        }
        legacy_song(&connection, "Alice/Bob/Carol", "Shared", None);
        let before = count(&connection, "albums");
        database::initialize(&mut connection).unwrap();
        assert_eq!(count(&connection, "albums"), before);
    }

    #[test]
    fn merges_title_apostrophe_variants_but_not_another_artist_or_named_edition() {
        let mut connection = legacy();
        for title in [
            "Mama's Gun",
            "Mama’s Gun",
            "Mamas Gun",
            "Mama's Gun (Deluxe)",
        ] {
            legacy_song(&connection, "Artist", title, None);
        }
        legacy_song(&connection, "Other Artist", "Mamas Gun", None);
        database::initialize(&mut connection).unwrap();
        assert_eq!(count(&connection, "albums"), 3);
        assert_eq!(count(&connection, "songs"), 5);
        assert_eq!(title_key("Mama’s Gun"), title_key("Mamas Gun"));
    }

    #[cfg(feature = "load-test")]
    #[test]
    #[ignore = "requires an explicitly prepared local library COPY under perf/"]
    fn repair_library_copy() {
        let path = std::path::PathBuf::from(
            std::env::var("IPOD_ALBUM_REPAIR_COPY").expect("library copy path"),
        )
        .canonicalize()
        .unwrap();
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("perf")
            .canonicalize()
            .unwrap();
        assert!(
            path.starts_with(root)
                && path
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .ends_with(".copy.sqlite3"),
            "only an explicit workspace test copy is allowed"
        );
        let mut connection = Connection::open(&path).unwrap();
        database::initialize(&mut connection).unwrap();
        for album in albums(&connection, None).unwrap() {
            if album.name.contains("Mama") || album.name.contains("Emergency") {
                println!("{} | {} | {} songs", album.name, album.artist, album.songs);
            }
        }
        let issues: usize = connection
            .prepare("PRAGMA foreign_key_check")
            .unwrap()
            .query_map([], |_| Ok(()))
            .unwrap()
            .count();
        assert_eq!(issues, 0);
    }
}
