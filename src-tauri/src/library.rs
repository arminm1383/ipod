use lofty::{
    file::{AudioFile, TaggedFileExt},
    picture::{MimeType, PictureType},
    tag::{Accessor, ItemKey},
};
use serde::Serialize;
use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    io,
    path::{Path, PathBuf},
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: Option<String>,
    pub track_number: Option<u32>,
    pub disc_number: Option<u32>,
    pub duration: f64,
    pub cover: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Library {
    pub folder: String,
    pub tracks: Vec<Track>,
    pub skipped: usize,
}

fn collect_audio(directory: &Path, files: &mut Vec<PathBuf>) -> io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        // Do not follow links outside the application's music folder.
        let kind = entry.file_type()?;
        let path = entry.path();
        if kind.is_dir() {
            collect_audio(&path, files)?;
        } else if kind.is_file() {
            let extension = path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if matches!(
                extension.as_str(),
                "mp3" | "m4a" | "aac" | "wav" | "flac" | "aif" | "aiff" | "ogg" | "opus"
            ) {
                files.push(path);
            }
        }
    }
    Ok(())
}

fn sidecar_cover(path: &Path) -> Option<String> {
    let parent = path.parent()?;
    let stem = path.file_stem()?.to_string_lossy();
    for name in [
        format!("{stem}.jpg"),
        format!("{stem}.png"),
        "cover.jpg".into(),
        "cover.png".into(),
    ] {
        let candidate = parent.join(name);
        if fs::symlink_metadata(&candidate).is_ok_and(|metadata| metadata.file_type().is_file()) {
            return Some(candidate.to_string_lossy().into_owned());
        }
    }
    None
}

fn embedded_cover(
    path: &Path,
    file: &lofty::file::TaggedFile,
    artwork_dir: &Path,
) -> Option<String> {
    let picture = file
        .tags()
        .iter()
        .flat_map(|tag| tag.pictures())
        .find(|picture| picture.pic_type() == PictureType::CoverFront)
        .or_else(|| file.tags().iter().flat_map(|tag| tag.pictures()).next())?;
    let extension = match picture.mime_type()? {
        MimeType::Png => "png",
        MimeType::Jpeg => "jpg",
        MimeType::Gif => "gif",
        _ => return None,
    };
    let metadata = fs::metadata(path).ok()?;
    let mut hash = DefaultHasher::new();
    path.hash(&mut hash);
    metadata.len().hash(&mut hash);
    metadata.modified().ok()?.hash(&mut hash);
    let target = artwork_dir.join(format!("{:016x}.{extension}", hash.finish()));
    if !target.exists() {
        fs::write(&target, picture.data()).ok()?;
    }
    Some(target.to_string_lossy().into_owned())
}

pub fn read_library(music_dir: &Path, artwork_dir: &Path) -> io::Result<Library> {
    fs::create_dir_all(music_dir)?;
    fs::create_dir_all(artwork_dir)?;
    let music_dir = music_dir.canonicalize()?;
    let artwork_dir = artwork_dir.canonicalize()?;
    let mut files = Vec::new();
    collect_audio(&music_dir, &mut files)?;
    files.sort_by_key(|path| (path.to_string_lossy().to_lowercase(), path.clone()));
    let mut tracks = Vec::new();
    let mut skipped = 0;
    for path in files {
        let Ok(file) = lofty::read_from_path(&path) else {
            skipped += 1;
            continue;
        };
        let tag = file.primary_tag().or_else(|| file.first_tag());
        let text = |value: Option<std::borrow::Cow<'_, str>>, fallback: &str| {
            value
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.trim().to_owned())
                .unwrap_or_else(|| fallback.to_owned())
        };
        let filename = path.file_stem().unwrap_or_default().to_string_lossy();
        let cover = embedded_cover(&path, &file, &artwork_dir).or_else(|| sidecar_cover(&path));
        tracks.push(Track {
            id: path
                .strip_prefix(&music_dir)
                .unwrap()
                .to_string_lossy()
                .into_owned(),
            path: path.to_string_lossy().into_owned(),
            title: text(tag.and_then(|t| t.title()), &filename),
            artist: text(tag.and_then(|t| t.artist()), "Unknown artist"),
            album: text(tag.and_then(|t| t.album()), "Local collection"),
            album_artist: tag
                .and_then(|t| t.get_string(ItemKey::AlbumArtist))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
            track_number: tag.and_then(|t| t.track()),
            disc_number: tag.and_then(|t| t.disk()),
            duration: file.properties().duration().as_secs_f64(),
            cover,
        });
    }
    Ok(Library {
        folder: music_dir.to_string_lossy().into_owned(),
        tracks,
        skipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let directory = std::env::temp_dir().join(format!(
                "ipod-library-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(&directory).unwrap();
            Self(directory)
        }
        fn scan(&self) -> Library {
            read_library(&self.0.join("Music"), &self.0.join("Artwork")).unwrap()
        }
        fn wav(&self, name: &str) -> PathBuf {
            let path = self.0.join("Music").join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let mut bytes = Vec::new();
            bytes.extend_from_slice(b"RIFF");
            bytes.extend_from_slice(&16036_u32.to_le_bytes());
            bytes.extend_from_slice(b"WAVEfmt ");
            bytes.extend_from_slice(&16_u32.to_le_bytes());
            bytes.extend_from_slice(&1_u16.to_le_bytes()); // PCM
            bytes.extend_from_slice(&1_u16.to_le_bytes()); // Mono
            bytes.extend_from_slice(&8000_u32.to_le_bytes());
            bytes.extend_from_slice(&16000_u32.to_le_bytes());
            bytes.extend_from_slice(&2_u16.to_le_bytes());
            bytes.extend_from_slice(&16_u16.to_le_bytes());
            bytes.extend_from_slice(b"data");
            bytes.extend_from_slice(&16000_u32.to_le_bytes());
            bytes.resize(16044, 0);
            fs::write(&path, bytes).unwrap();
            path
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn creates_an_empty_persistent_library() {
        let fixture = Fixture::new();
        let library = fixture.scan();
        assert!(Path::new(&library.folder).is_dir());
        assert!(library.tracks.is_empty());
        assert_eq!(library.skipped, 0);
    }

    #[test]
    fn reads_real_audio_metadata_and_falls_back_to_filenames() {
        use lofty::{
            config::WriteOptions,
            tag::{Tag, TagExt, TagType},
        };
        let fixture = Fixture::new();
        let tagged = fixture.wav("Albums/z-song.wav");
        fixture.wav("a-song.WAV");
        let mut tag = Tag::new(TagType::RiffInfo);
        tag.set_title("Actual title".into());
        tag.set_artist("Actual artist".into());
        tag.set_album("Actual album".into());
        tag.save_to_path(tagged, WriteOptions::default()).unwrap();
        fs::write(fixture.0.join("Music/Albums/cover.jpg"), b"sidecar artwork").unwrap();
        fs::write(fixture.0.join("Music/ignore.txt"), b"not audio").unwrap();
        fs::write(fixture.0.join("Music/broken.mp3"), b"not an mp3").unwrap();
        let library = fixture.scan();
        assert_eq!(library.tracks.len(), 2);
        assert_eq!(library.skipped, 1);
        assert_eq!(library.tracks[0].title, "a-song");
        assert_eq!(library.tracks[0].artist, "Unknown artist");
        assert!((library.tracks[0].duration - 1.0).abs() < 0.01);
        assert_eq!(library.tracks[1].title, "Actual title");
        assert_eq!(library.tracks[1].artist, "Actual artist");
        assert_eq!(library.tracks[1].album, "Actual album");
        assert!(library.tracks[1]
            .cover
            .as_ref()
            .unwrap()
            .ends_with("Albums/cover.jpg"));
        fs::remove_file(fixture.0.join("Music/a-song.WAV")).unwrap();
        assert_eq!(fixture.scan().tracks.len(), 1);
    }

    #[test]
    fn exports_album_artist_and_disc_track_order_from_tags() {
        use lofty::{
            config::WriteOptions,
            tag::{Tag, TagExt, TagType},
        };
        let fixture = Fixture::new();
        let path = fixture.wav("album-song.wav");
        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_album("An Album".into());
        tag.insert_text(ItemKey::AlbumArtist, "Album Artist".into());
        tag.set_track(3);
        tag.set_disk(2);
        tag.save_to_path(path, WriteOptions::default()).unwrap();
        let library = fixture.scan();
        assert_eq!(library.tracks[0].album, "An Album");
        assert_eq!(
            library.tracks[0].album_artist.as_deref(),
            Some("Album Artist")
        );
        assert_eq!(library.tracks[0].track_number, Some(3));
        assert_eq!(library.tracks[0].disc_number, Some(2));
    }

    #[test]
    fn extracts_embedded_cover_art_into_a_reusable_local_cache() {
        use lofty::{
            config::WriteOptions,
            picture::Picture,
            tag::{Tag, TagExt, TagType},
        };
        let fixture = Fixture::new();
        let song = fixture.wav("with-art.wav");
        let png = vec![
            137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1,
            8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 8, 29, 99, 248, 207, 192,
            240, 31, 0, 5, 128, 2, 63, 73, 194, 219, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96,
            130,
        ];
        let mut tag = Tag::new(TagType::Id3v2);
        tag.push_picture(
            Picture::unchecked(png.clone())
                .mime_type(MimeType::Png)
                .pic_type(PictureType::CoverFront)
                .build(),
        );
        tag.save_to_path(song, WriteOptions::default()).unwrap();
        let library = fixture.scan();
        let cached = library.tracks[0].cover.as_ref().unwrap();
        assert_eq!(fs::read(cached).unwrap(), png);
        assert_eq!(fixture.scan().tracks[0].cover.as_ref(), Some(cached));
    }

    #[cfg(unix)]
    #[test]
    fn ignores_links_outside_the_music_folder() {
        let fixture = Fixture::new();
        let source = fixture.wav("original.wav");
        let outside = fixture.0.join("outside.wav");
        fs::copy(source, &outside).unwrap();
        std::os::unix::fs::symlink(outside, fixture.0.join("Music/link.wav")).unwrap();
        std::os::unix::fs::symlink(&fixture.0, fixture.0.join("Music/loop")).unwrap();
        assert_eq!(fixture.scan().tracks.len(), 1);
    }
}
