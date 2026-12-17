use lofty::{
    file::{AudioFile, TaggedFileExt},
    picture::{MimeType, PictureType},
    tag::{Accessor, ItemKey},
};
use serde::Serialize;
use std::io::Cursor;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: Option<String>,
    pub track_number: Option<u32>,
    pub disc_number: Option<u32>,
    pub duration: f64,
    pub cover: Option<Cover>,
}

#[derive(Debug, Serialize)]
pub struct Cover {
    pub mime: String,
    pub bytes: Vec<u8>,
}

// The caller owns the MP3 bytes. Parsing never opens or writes a filesystem path.
pub fn read_mp3(bytes: &[u8], filename: &str) -> Result<Track, String> {
    let file = lofty::probe::Probe::new(Cursor::new(bytes))
        .guess_file_type()
        .map_err(|error| error.to_string())?
        .read()
        .map_err(|error| error.to_string())?;
    if file.file_type() != lofty::file::FileType::Mpeg {
        return Err("Only MP3 files can be imported.".into());
    }
    let tag = file.primary_tag().or_else(|| file.first_tag());
    let text = |value: Option<std::borrow::Cow<'_, str>>, fallback: &str| {
        value
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.trim().to_owned())
            .unwrap_or_else(|| fallback.to_owned())
    };
    let cover = file
        .tags()
        .iter()
        .flat_map(|tag| tag.pictures())
        .find(|picture| picture.pic_type() == PictureType::CoverFront)
        .or_else(|| file.tags().iter().flat_map(|tag| tag.pictures()).next())
        .and_then(|picture| {
            let mime = match picture.mime_type()? {
                MimeType::Png => "image/png",
                MimeType::Jpeg => "image/jpeg",
                MimeType::Gif => "image/gif",
                _ => return None,
            };
            Some(Cover {
                mime: mime.into(),
                bytes: picture.data().to_vec(),
            })
        });
    Ok(Track {
        title: text(tag.and_then(|t| t.title()), filename),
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
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_corrupt_mp3_bytes() {
        assert!(read_mp3(b"not an MP3", "song").is_err());
        assert!(read_mp3(&[], "empty").is_err());
    }
}
