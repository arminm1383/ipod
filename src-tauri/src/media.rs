//! On-demand BLOB delivery. Only known song IDs are accepted, never filesystem paths.
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::{path::Path, time::Duration};
use tauri::http::{header, Method, Request, Response, StatusCode};

pub fn serve(path: &Path, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY);
    match connection {
        Ok(connection) => {
            let _ = connection.busy_timeout(Duration::from_secs(5));
            respond(&connection, &request)
                .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
        }
        Err(_) => empty(StatusCode::SERVICE_UNAVAILABLE),
    }
}

fn empty(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(status).body(Vec::new()).unwrap()
}

fn byte_range(value: &str, size: usize) -> Option<(usize, usize)> {
    let value = value.strip_prefix("bytes=")?;
    if value.contains(',') || size == 0 {
        return None;
    }
    let (start, end) = value.split_once('-')?;
    if start.is_empty() {
        let suffix: usize = end.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        return Some((size.saturating_sub(suffix), size - 1));
    }
    let start: usize = start.parse().ok()?;
    let end = if end.is_empty() {
        size - 1
    } else {
        end.parse::<usize>().ok()?.min(size - 1)
    };
    if start >= size || end < start {
        None
    } else {
        Some((start, end))
    }
}

fn respond(
    connection: &Connection,
    request: &Request<Vec<u8>>,
) -> rusqlite::Result<Response<Vec<u8>>> {
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return Ok(empty(StatusCode::METHOD_NOT_ALLOWED));
    }
    let Ok(path) = percent_encoding::percent_decode_str(request.uri().path()).decode_utf8() else {
        return Ok(empty(StatusCode::BAD_REQUEST));
    };
    let Some((kind, id)) = path.trim_start_matches('/').split_once('/') else {
        return Ok(empty(StatusCode::NOT_FOUND));
    };
    if uuid::Uuid::parse_str(id).is_err() {
        return Ok(empty(StatusCode::NOT_FOUND));
    }
    let (column, mime_query) = match kind {
        "audio" => ("audio", "'audio/mpeg'"),
        "cover" => ("artwork", "artwork_mime"),
        _ => return Ok(empty(StatusCode::NOT_FOUND)),
    };
    let metadata: Option<(Option<i64>, Option<String>)> = connection
        .query_row(
            &format!("SELECT length({column}), {mime_query} FROM songs WHERE song_id = ?1"),
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((Some(size), Some(mime))) = metadata else {
        return Ok(empty(StatusCode::NOT_FOUND));
    };
    let size = size as usize;
    let range = request.headers().get(header::RANGE);
    let bounds = range
        .and_then(|value| value.to_str().ok())
        .and_then(|value| byte_range(value, size));
    if range.is_some() && bounds.is_none() {
        return Ok(Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{size}"))
            .body(Vec::new())
            .unwrap());
    }
    let (start, length) = bounds
        .map(|(start, end)| (start, end - start + 1))
        .unwrap_or((0, size));
    let bytes = if request.method() == Method::HEAD {
        Vec::new()
    } else {
        connection.query_row(
            &format!("SELECT substr({column}, ?2, ?3) FROM songs WHERE song_id = ?1"),
            params![id, (start + 1) as i64, length as i64],
            |row| row.get(0),
        )?
    };
    let mut response = Response::builder()
        .status(if bounds.is_some() {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, length)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(
            header::CACHE_CONTROL,
            "private, max-age=31536000, immutable",
        );
    if let Some((start, end)) = bounds {
        response = response.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    Ok(response
        .body(bytes)
        .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR)))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (Connection, String) {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE songs (song_id TEXT, audio BLOB, artwork BLOB, artwork_mime TEXT);",
            )
            .unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        connection
            .execute(
                "INSERT INTO songs VALUES (?1, ?2, ?3, 'image/jpeg')",
                params![id, b"0123456789".as_slice(), b"image".as_slice()],
            )
            .unwrap();
        (connection, id)
    }
    #[test]
    fn serves_full_head_and_byte_ranges_without_file_paths() {
        let (connection, id) = fixture();
        let request = |method: &str, range: Option<&str>| {
            let mut builder = Request::builder()
                .method(method)
                .uri(format!("ipod://localhost/audio%2F{id}"));
            if let Some(range) = range {
                builder = builder.header(header::RANGE, range);
            }
            respond(&connection, &builder.body(Vec::new()).unwrap()).unwrap()
        };
        assert_eq!(request("GET", None).body(), b"0123456789");
        let head = request("HEAD", None);
        assert!(head.body().is_empty());
        assert_eq!(head.headers()[header::CONTENT_LENGTH], "10");
        for (range, wanted) in [
            ("bytes=2-4", b"234".as_slice()),
            ("bytes=8-", b"89"),
            ("bytes=-2", b"89"),
            ("bytes=0-999", b"0123456789"),
        ] {
            let response = request("GET", Some(range));
            assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(response.body(), wanted);
        }
        for range in [
            "bytes=10-",
            "bytes=5-2",
            "bytes=-0",
            "bytes=0-1,4-5",
            "invalid",
        ] {
            assert_eq!(
                request("GET", Some(range)).status(),
                StatusCode::RANGE_NOT_SATISFIABLE
            );
        }
        let art = respond(
            &connection,
            &Request::builder()
                .uri(format!("ipod://localhost/cover/{id}"))
                .body(Vec::new())
                .unwrap(),
        )
        .unwrap();
        assert_eq!(art.body(), b"image");
        assert_eq!(art.headers()[header::CONTENT_TYPE], "image/jpeg");
        assert_eq!(
            request("POST", None).status(),
            StatusCode::METHOD_NOT_ALLOWED
        );
        let traversal = respond(
            &connection,
            &Request::builder()
                .uri("ipod://localhost/audio/%2E%2E%2Fsecret")
                .body(Vec::new())
                .unwrap(),
        )
        .unwrap();
        assert_eq!(traversal.status(), StatusCode::NOT_FOUND);
    }
}
