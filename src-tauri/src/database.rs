use crate::diagnostics::measure;
#[cfg(test)]
use crate::library::Cover;
use crate::library::{self, Track};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{path::PathBuf, sync::Mutex, time::Duration};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};
use uuid::Uuid;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSong {
    pub id: String,
    pub artist_id: String,
    pub album_id: String,
    pub filename: String,
    pub has_cover: bool,
    #[serde(flatten)]
    pub metadata: Track,
}

#[derive(Debug, Serialize)]
pub struct ImportResult {
    pub status: &'static str,
    pub track: SavedSong,
    #[serde(rename = "albumRedirects", skip_serializing_if = "Vec::is_empty")]
    pub album_redirects: Vec<crate::album_matching::AlbumRedirect>,
    #[cfg(feature = "load-test")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagnostics: Option<crate::load_test::NativeTiming>,
}

#[derive(Debug, Serialize)]
pub struct LibraryError {
    pub kind: &'static str,
    pub message: String,
}

impl From<rusqlite::Error> for LibraryError {
    fn from(error: rusqlite::Error) -> Self {
        Self::database(error.to_string())
    }
}

impl LibraryError {
    fn database(message: String) -> Self {
        Self {
            kind: "database",
            message,
        }
    }
}

// One repository owns the connection; the mutex serializes commands on blocking workers.
// Opening is lazy so failures can be reported in the window instead of aborting startup.
pub struct LibraryStore {
    path: PathBuf,
    connection: Mutex<Option<Connection>>,
}

impl LibraryStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            connection: Mutex::new(None),
        }
    }

    pub(crate) fn media_path(&self) -> &std::path::Path {
        &self.path
    }

    pub fn access<T>(
        &self,
        operation: impl FnOnce(&mut Connection) -> Result<T, LibraryError>,
    ) -> Result<T, LibraryError> {
        let mut guard = measure("repository_lock_ms", || self.connection.lock())
            .map_err(|_| LibraryError::database("Library connection unavailable.".into()))?;
        if guard.is_none() {
            if let Some(parent) = self.path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| LibraryError::database(error.to_string()))?;
            }
            let mut connection = Connection::open(&self.path)?;
            initialize(&mut connection)?;
            *guard = Some(connection);
        }
        operation(guard.as_mut().unwrap())
    }
}

pub(crate) fn initialize(connection: &mut Connection) -> Result<(), LibraryError> {
    connection.busy_timeout(Duration::from_secs(5))?;
    connection.pragma_update(None, "foreign_keys", true)?;
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: u32 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version > 3 {
        return Err(LibraryError::database(format!(
            "Library version {version} is newer than this application supports."
        )));
    }
    if version == 0 {
        tx.execute_batch(include_str!("../migrations/001_library.sql"))?;
    }
    if version < 2 {
        tx.execute_batch(include_str!("../migrations/002_library_index.sql"))?;
    }
    if version < 3 {
        tx.execute_batch(include_str!("../migrations/003_album_matching.sql"))?;
        crate::album_matching::migrate(&tx)?;
        tx.pragma_update(None, "user_version", 3)?;
    }
    tx.commit()?;
    Ok(())
}

pub(crate) fn normalize(value: &str) -> String {
    let mut normalized = String::new();
    for character in value
        .nfkd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
    {
        if character.is_alphanumeric() {
            normalized.push(character);
        } else if !normalized.ends_with(' ') && !normalized.is_empty() {
            normalized.push(' ');
        }
    }
    normalized.trim().to_owned()
}

fn artist_id(connection: &Connection, name: &str) -> rusqlite::Result<String> {
    let normalized = normalize(name);
    let id = Uuid::new_v4().to_string();
    connection.execute(
        "INSERT INTO artists (artist_id, name, normalized_name) VALUES (?1, ?2, ?3)
         ON CONFLICT(normalized_name) DO NOTHING",
        params![id, name, normalized],
    )?;
    connection.query_row(
        "SELECT artist_id FROM artists WHERE normalized_name = ?1",
        [normalized],
        |row| row.get(0),
    )
}

fn album_artist(track: &Track) -> String {
    if let Some(artist) = track
        .album_artist
        .as_deref()
        .filter(|name| !name.trim().is_empty())
    {
        return artist.trim().to_owned();
    }
    static FEATURING: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let pattern = FEATURING
        .get_or_init(|| regex::Regex::new(r"(?i)\s+(?:feat\.?|ft\.?|featuring)\s+.*$").unwrap());
    let artist = pattern.replace(&track.artist, "");
    let artist = artist.trim();
    if artist.is_empty() {
        "Unknown artist".into()
    } else {
        artist.into()
    }
}

pub fn import_song(
    connection: &mut Connection,
    filename: String,
    bytes: Vec<u8>,
) -> Result<ImportResult, LibraryError> {
    let hash = measure("hash_ms", || format!("{:x}", Sha256::digest(&bytes)));
    let tx = measure("transaction_begin_ms", || {
        connection.transaction_with_behavior(TransactionBehavior::Immediate)
    })?;
    let existing: Option<String> = measure("duplicate_lookup_ms", || {
        tx.query_row(
            "SELECT song_id FROM songs WHERE file_hash = ?1",
            [&hash],
            |row| row.get(0),
        )
        .optional()
    })?;
    if let Some(id) = existing {
        let track = measure("reread_ms", || song_by_id(&tx, &id))?;
        measure("commit_ms", || tx.commit())?;
        return Ok(ImportResult {
            album_redirects: crate::album_matching::redirects(connection, &track.album_id)?,
            status: "duplicate",
            #[cfg(feature = "load-test")]
            diagnostics: None,
            track,
        });
    }
    let fallback = filename
        .get(..filename.len().saturating_sub(4))
        .filter(|_| filename.to_ascii_lowercase().ends_with(".mp3"))
        .unwrap_or(&filename);
    let metadata =
        measure("parse_ms", || library::read_mp3(&bytes, fallback)).map_err(|message| {
            LibraryError {
                kind: "invalid",
                message,
            }
        })?;
    let id = measure("inserts_ms", || {
        insert_song(&tx, &filename, &bytes, &hash, &metadata)
    })?;
    crate::album_matching::reconcile(&tx, &crate::album_matching::title_key(&metadata.album))?;
    let track = measure("reread_ms", || song_by_id(&tx, &id))?;
    let album_redirects = crate::album_matching::redirects(&tx, &track.album_id)?;
    measure("commit_ms", || tx.commit())?;
    Ok(ImportResult {
        album_redirects,
        status: "imported",
        #[cfg(feature = "load-test")]
        diagnostics: None,
        track,
    })
}

fn insert_song(
    connection: &Connection,
    filename: &str,
    bytes: &[u8],
    hash: &str,
    metadata: &Track,
) -> rusqlite::Result<String> {
    let artist = artist_id(connection, &metadata.artist)?;
    let album_artist = artist_id(connection, &album_artist(metadata))?;
    let album_name = metadata
        .album
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let album_key = crate::album_matching::title_key(&album_name);
    let album = Uuid::new_v4().to_string();
    connection.execute(
        "INSERT INTO albums (album_id, name, normalized_name, artist_id) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(normalized_name, artist_id) DO NOTHING",
        params![album, album_name, album_key, album_artist],
    )?;
    let album: String = connection.query_row(
        "SELECT album_id FROM albums WHERE normalized_name = ?1 AND artist_id = ?2",
        params![album_key, album_artist],
        |row| row.get(0),
    )?;
    let id = Uuid::new_v4().to_string();
    connection.execute(
        "INSERT INTO songs (song_id, name, artist_id, album_id, file_hash, filename, audio,
            duration, disc_number, track_number, artwork, artwork_mime, album_artist_tag, album_artist_checked)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 1)",
        params![
            id,
            metadata.title,
            artist,
            album,
            hash,
            filename,
            bytes,
            metadata.duration,
            metadata.disc_number,
            metadata.track_number,
            metadata.cover.as_ref().map(|cover| &cover.bytes),
            metadata.cover.as_ref().map(|cover| &cover.mime),
            metadata.album_artist
        ],
    )?;
    Ok(id)
}

// Keep large BLOB columns out of all library/import responses. Playback fetches them by ID.
const SELECT_SONGS: &str = "SELECT s.song_id, s.artist_id, s.album_id, s.filename,
    s.name, ar.name, al.name, aa.name, s.track_number, s.disc_number, s.duration,
    s.artwork IS NOT NULL
    FROM songs s INDEXED BY songs_library JOIN artists ar ON ar.artist_id = s.artist_id
    JOIN albums al ON al.album_id = s.album_id
    JOIN artists aa ON aa.artist_id = al.artist_id";

fn read_song(row: &rusqlite::Row<'_>) -> rusqlite::Result<SavedSong> {
    Ok(SavedSong {
        id: row.get(0)?,
        artist_id: row.get(1)?,
        album_id: row.get(2)?,
        filename: row.get(3)?,
        has_cover: row.get(11)?,
        metadata: Track {
            title: row.get(4)?,
            artist: row.get(5)?,
            album: row.get(6)?,
            album_artist: row.get(7)?,
            track_number: row.get(8)?,
            disc_number: row.get(9)?,
            duration: row.get(10)?,
            cover: None,
        },
    })
}

fn song_by_id(connection: &Connection, id: &str) -> rusqlite::Result<SavedSong> {
    connection.query_row(
        &format!("{SELECT_SONGS} WHERE s.song_id = ?1"),
        [id],
        read_song,
    )
}

pub fn load_library(connection: &Connection) -> Result<Vec<SavedSong>, LibraryError> {
    let mut statement = connection.prepare(&format!("{SELECT_SONGS} ORDER BY s.rowid"))?;
    let songs = statement
        .query_map([], read_song)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(songs)
}

#[cfg(test)]
mod tests {
    use super::*;
    const MP3: &[u8] = include_bytes!("../tests/fixtures/tone.mp3");

    fn connection() -> Connection {
        let mut connection = Connection::open_in_memory().unwrap();
        initialize(&mut connection).unwrap();
        connection
    }

    fn count(connection: &Connection, table: &str) -> i64 {
        connection
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    fn metadata(artist: &str, album_artist: Option<&str>, album: &str) -> Track {
        Track {
            title: "Song".into(),
            artist: artist.into(),
            album: album.into(),
            album_artist: album_artist.map(str::to_owned),
            track_number: Some(3),
            disc_number: Some(2),
            duration: 1.0,
            cover: Some(Cover {
                mime: "image/png".into(),
                bytes: vec![1, 2, 3],
            }),
        }
    }

    #[test]
    fn migrations_are_repeatable_and_reject_newer_versions_without_changes() {
        let mut connection = connection();
        initialize(&mut connection).unwrap();
        let version: u32 = connection
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(version, 3);
        connection.pragma_update(None, "user_version", 4).unwrap();
        assert!(initialize(&mut connection)
            .unwrap_err()
            .message
            .contains("newer"));
        assert_eq!(
            connection
                .pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))
                .unwrap(),
            4
        );
    }

    #[test]
    fn upgrades_version_one_in_place_and_reads_through_metadata_index() {
        let mut connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(include_str!("../migrations/001_library.sql"))
            .unwrap();
        connection.pragma_update(None, "user_version", 1).unwrap();
        let artist = artist_id(&connection, "Artist").unwrap();
        let id = Uuid::new_v4().to_string();
        connection
            .execute(
                "INSERT INTO albums VALUES ('legacy-album','Album','album',?1)",
                [&artist],
            )
            .unwrap();
        connection.execute("INSERT INTO songs(song_id,name,artist_id,album_id,file_hash,filename,audio,duration,artwork,artwork_mime)
            VALUES (?1,'Song',?2,'legacy-album',?3,'song.mp3',?4,1,?5,'image/png')",
            params![id, artist, "f".repeat(64), MP3, vec![1u8,2,3]]).unwrap();
        initialize(&mut connection).unwrap();
        let songs = load_library(&connection).unwrap();
        assert_eq!(songs[0].id, id);
        assert!(songs[0].has_cover);
        let bytes: Vec<u8> = connection
            .query_row("SELECT audio FROM songs WHERE song_id=?1", [&id], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(bytes, MP3);
        let plan = connection
            .prepare(&format!("EXPLAIN QUERY PLAN {SELECT_SONGS}"))
            .unwrap()
            .query_map([], |row| row.get::<_, String>(3))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(plan.iter().any(|line| line.contains("songs_library")));
    }

    #[test]
    fn identical_files_keep_their_id_but_distinct_bytes_create_variants() {
        let mut connection = connection();
        let first = import_song(&mut connection, "one.mp3".into(), MP3.to_vec()).unwrap();
        let again = import_song(&mut connection, "renamed.mp3".into(), MP3.to_vec()).unwrap();
        assert_eq!(first.status, "imported");
        assert_eq!(again.status, "duplicate");
        assert_eq!(first.track.id, again.track.id);
        assert_eq!(
            Uuid::parse_str(&first.track.id).unwrap().get_version_num(),
            4
        );
        // A trailing ID3v1 tag changes the file, but leaves the recording the same.
        let mut variant = MP3.to_vec();
        variant.extend_from_slice(b"TAG");
        variant.extend_from_slice(&[0; 125]);
        let second = import_song(&mut connection, "variant.mp3".into(), variant).unwrap();
        assert_ne!(first.track.id, second.track.id);
        assert_eq!(count(&connection, "songs"), 2);
        assert_eq!(count(&connection, "albums"), 1);
        assert_eq!(first.track.metadata.title, "one");
        assert_eq!(first.track.metadata.artist, "Unknown artist");
        assert!(first.track.metadata.duration > 0.0);
    }

    #[test]
    fn album_ids_group_compilations_and_normalized_tags_but_keep_editions_separate() {
        let connection = connection();
        let a = insert_song(
            &connection,
            "3.mp3",
            MP3,
            &"a".repeat(64),
            &metadata("Guest 1", Some("The Band"), " Café — Sessions "),
        )
        .unwrap();
        let b = insert_song(
            &connection,
            "10.mp3",
            MP3,
            &"b".repeat(64),
            &metadata("Guest 2", Some("the band"), "CAFE sessions"),
        )
        .unwrap();
        let c = insert_song(
            &connection,
            "2.mp3",
            MP3,
            &"c".repeat(64),
            &metadata("Guest 2", Some("The Band"), "Cafe Sessions Deluxe"),
        )
        .unwrap();
        let d = insert_song(
            &connection,
            "4.mp3",
            MP3,
            &"d".repeat(64),
            &metadata("Other", None, "Cafe Sessions"),
        )
        .unwrap();
        let first = song_by_id(&connection, &a).unwrap();
        let second = song_by_id(&connection, &b).unwrap();
        assert_eq!(first.album_id, second.album_id);
        assert_ne!(first.artist_id, second.artist_id);
        assert_ne!(
            first.album_id,
            song_by_id(&connection, &c).unwrap().album_id
        );
        assert_ne!(
            first.album_id,
            song_by_id(&connection, &d).unwrap().album_id
        );
        assert_eq!(first.metadata.track_number, Some(3));
        assert_eq!(first.metadata.disc_number, Some(2));
        assert!(first.has_cover);
        let art: Vec<u8> = connection
            .query_row("SELECT artwork FROM songs WHERE song_id=?1", [&a], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(art, vec![1, 2, 3]);
        assert_eq!(
            album_artist(&metadata("The Band feat. Guest", None, "Album")),
            "The Band"
        );
    }

    #[test]
    fn imports_real_mp3_tags_and_embedded_artwork() {
        use lofty::{
            config::WriteOptions,
            picture::{MimeType, Picture, PictureType},
            tag::{Accessor, ItemKey, Tag, TagExt, TagType},
        };
        let png = vec![
            137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1,
            8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 8, 29, 99, 248, 207, 192,
            240, 31, 0, 5, 128, 2, 63, 73, 194, 219, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96,
            130,
        ];
        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_title("Actual song".into());
        tag.set_artist("Guest artist".into());
        tag.set_album("Actual album".into());
        tag.insert_text(ItemKey::AlbumArtist, "Album artist".into());
        tag.set_track(4);
        tag.set_disk(2);
        tag.push_picture(
            Picture::unchecked(png.clone())
                .mime_type(MimeType::Png)
                .pic_type(PictureType::CoverFront)
                .build(),
        );
        let mut cursor = std::io::Cursor::new(MP3.to_vec());
        tag.save_to(&mut cursor, WriteOptions::default()).unwrap();
        let bytes = cursor.into_inner();
        let mut connection = connection();
        let track = import_song(&mut connection, "tagged.mp3".into(), bytes.clone())
            .unwrap()
            .track;
        assert_eq!(track.metadata.title, "Actual song");
        assert_eq!(track.metadata.artist, "Guest artist");
        assert_eq!(track.metadata.album, "Actual album");
        assert_eq!(track.metadata.album_artist.as_deref(), Some("Album artist"));
        assert_ne!(
            track.artist_id,
            connection
                .query_row(
                    "SELECT artist_id FROM albums WHERE album_id = ?1",
                    [&track.album_id],
                    |row| row.get::<_, String>(0)
                )
                .unwrap()
        );
        assert_eq!(track.metadata.track_number, Some(4));
        assert_eq!(track.metadata.disc_number, Some(2));
        assert!(track.has_cover);
        assert!(track.metadata.cover.is_none());
        let saved: (Vec<u8>, Vec<u8>, String) = connection
            .query_row(
                "SELECT audio, artwork, artwork_mime FROM songs WHERE song_id=?1",
                [&track.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(saved.0, bytes);
        assert_eq!(saved.1, png);
        assert_eq!(saved.2, "image/png");
    }

    #[test]
    fn constraints_enforce_primary_keys_hashes_and_foreign_keys() {
        let mut connection = connection();
        let song = import_song(&mut connection, "song.mp3".into(), MP3.to_vec())
            .unwrap()
            .track;
        assert!(connection
            .execute("UPDATE songs SET artist_id = 'missing'", [])
            .is_err());
        assert!(connection
            .execute("UPDATE songs SET album_id = 'missing'", [])
            .is_err());
        assert!(connection.execute("DELETE FROM artists", []).is_err());
        assert!(connection.execute("DELETE FROM albums", []).is_err());
        // A new hash cannot bypass the primary key, and a new ID cannot bypass the hash.
        for (id, hash) in [
            (song.id, "e".repeat(64)),
            (
                Uuid::new_v4().to_string(),
                format!("{:x}", Sha256::digest(MP3)),
            ),
        ] {
            assert!(connection.execute(
                "INSERT INTO songs(song_id,name,artist_id,album_id,file_hash,filename,audio,duration,disc_number,track_number,artwork,artwork_mime) SELECT ?1, name, artist_id, album_id, ?2, filename,
                 audio, duration, disc_number, track_number, artwork, artwork_mime FROM songs LIMIT 1",
                params![id, hash],
            ).is_err());
        }
        assert_eq!(count(&connection, "songs"), 1);
    }

    #[test]
    fn failed_imports_roll_back_artist_album_and_song_changes() {
        let mut connection = connection();
        assert_eq!(
            import_song(&mut connection, "bad.mp3".into(), vec![0, 1])
                .unwrap_err()
                .kind,
            "invalid"
        );
        connection.execute_batch("CREATE TRIGGER fail_import BEFORE INSERT ON songs BEGIN SELECT RAISE(ABORT, 'test failure'); END;").unwrap();
        assert_eq!(
            import_song(&mut connection, "song.mp3".into(), MP3.to_vec())
                .unwrap_err()
                .kind,
            "database"
        );
        for table in ["songs", "artists", "albums"] {
            assert_eq!(count(&connection, table), 0);
        }
    }

    #[test]
    fn reopening_restores_ids_audio_and_artwork_without_the_original_file() {
        let path = std::env::temp_dir().join(format!("ipod-db-{}.sqlite3", Uuid::new_v4()));
        let first = LibraryStore::new(path.clone());
        let id = first
            .access(|connection| {
                import_song(connection, "song.mp3".into(), MP3.to_vec())
                    .map(|result| result.track.id)
            })
            .unwrap();
        let art_id = first
            .access(|connection| {
                Ok(insert_song(
                    connection,
                    "art.mp3",
                    MP3,
                    &"f".repeat(64),
                    &metadata("Artist", None, "Album"),
                )?)
            })
            .unwrap();
        drop(first);
        let second = LibraryStore::new(path.clone());
        let songs = second
            .access(|connection| load_library(connection))
            .unwrap();
        assert_eq!(songs.len(), 2);
        assert_eq!(songs[0].id, id);
        let response = crate::media::serve(
            &path,
            tauri::http::Request::builder()
                .uri(format!("ipod://localhost/audio/{}", songs[0].id))
                .body(Vec::new())
                .unwrap(),
        );
        assert_eq!(response.body(), MP3);
        assert_eq!(songs[1].id, art_id);
        assert!(songs[1].has_cover);
        drop(second);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn unreadable_database_is_not_replaced() {
        let path = std::env::temp_dir().join(format!("ipod-bad-db-{}.sqlite3", Uuid::new_v4()));
        let bytes = b"not a SQLite database";
        std::fs::write(&path, bytes).unwrap();
        let store = LibraryStore::new(path.clone());
        assert!(store.access(|connection| load_library(connection)).is_err());
        drop(store);
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        std::fs::remove_file(path).unwrap();
    }
}

#[cfg(all(test, feature = "load-test"))]
mod performance_tests {
    use super::*;
    use serde_json::json;
    use std::{
        io::{self, Write},
        time::Instant,
    };

    #[derive(Default)]
    struct Count(usize);
    impl Write for Count {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    #[ignore = "controlled repository profiling, not a desktop benchmark"]
    fn repository_load_profile() {
        let manifest_path = PathBuf::from(
            std::env::var("IPOD_LOAD_TEST_FIXTURE_MANIFEST").expect("fixture manifest"),
        );
        let output = PathBuf::from(
            std::env::var("IPOD_LOAD_TEST_PROFILE_DIR").expect("new output directory"),
        );
        std::fs::create_dir(&output).expect("output must not exist");
        let manifest: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&manifest_path).unwrap()).unwrap();
        let fixtures = manifest["songs"].as_array().unwrap();
        let mut measurements = Vec::new();
        for repetition in 0..3 {
            let sizes = [1, 10, 50, 100];
            for count in sizes[repetition..]
                .iter()
                .chain(sizes[..repetition].iter())
                .copied()
            {
                let path = output.join(format!("{repetition}-{count}.sqlite3"));
                let store = LibraryStore::new(path);
                store
                    .access(|connection| {
                        assert!(load_library(connection)?.is_empty());
                        Ok(())
                    })
                    .unwrap();
                let mut read_ms = 0.0;
                let mut import_ms = 0.0;
                let mut response_serialize_ms = 0.0;
                let mut response_bytes = 0;
                for fixture in fixtures.iter().take(count) {
                    let name = fixture["filename"].as_str().unwrap();
                    let started = Instant::now();
                    let bytes =
                        std::fs::read(manifest_path.parent().unwrap().join("corpus").join(name))
                            .unwrap();
                    read_ms += started.elapsed().as_secs_f64() * 1000.0;
                    let started = Instant::now();
                    let result = store
                        .access(|connection| import_song(connection, name.into(), bytes))
                        .unwrap();
                    import_ms += started.elapsed().as_secs_f64() * 1000.0;
                    assert_eq!(result.status, "imported");
                    let started = Instant::now();
                    let mut sink = Count::default();
                    serde_json::to_writer(&mut sink, &result).unwrap();
                    response_serialize_ms += started.elapsed().as_secs_f64() * 1000.0;
                    response_bytes += sink.0;
                }
                drop(store);
                let reopened =
                    LibraryStore::new(output.join(format!("{repetition}-{count}.sqlite3")));
                let started = Instant::now();
                let songs = reopened
                    .access(|connection| load_library(connection))
                    .unwrap();
                let load_ms = started.elapsed().as_secs_f64() * 1000.0;
                assert_eq!(songs.len(), count);
                let started = Instant::now();
                let mut sink = Count::default();
                serde_json::to_writer(&mut sink, &songs).unwrap();
                let load_serialize_ms = started.elapsed().as_secs_f64() * 1000.0;
                let row = json!({"count": count, "repetition": repetition + 1, "readMs": read_ms,
                    "importMs": import_ms, "responseSerializeMs": response_serialize_ms,
                    "responseBytes": response_bytes, "restartLoadMs": load_ms,
                    "restartSerializeMs": load_serialize_ms, "restartResponseBytes": sink.0});
                println!("{row}");
                measurements.push(row);
                std::fs::write(output.join("measurements.json"), serde_json::to_vec_pretty(&json!({
                    "scope": "Native repository + counting-sink JSON serialization; excludes IPC, JS, presentation and actual encoded-buffer allocation",
                    "manifest": manifest_path, "measurements": measurements
                })).unwrap()).unwrap();
            }
        }
    }
}
