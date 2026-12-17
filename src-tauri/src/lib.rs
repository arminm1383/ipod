mod album_matching;
mod database;
mod diagnostics;
mod library;
#[cfg(feature = "load-test")]
mod load_test;
mod media;
mod overlay;
mod tray;
mod upload;

use database::{ImportResult, LibraryError, LibraryStore, SavedSong};
use std::sync::Arc;
use tauri::Manager;

#[tauri::command]
async fn load_library(
    store: tauri::State<'_, Arc<LibraryStore>>,
) -> Result<Vec<SavedSong>, LibraryError> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.access(|connection| database::load_library(connection))
    })
    .await
    .map_err(|error| LibraryError {
        kind: "database",
        message: error.to_string(),
    })?
}

fn import_payload(request: &tauri::ipc::Request<'_>) -> Result<(String, Vec<u8>), LibraryError> {
    decode_payload(request.headers(), request.body())
}

fn decode_payload(
    headers: &tauri::http::HeaderMap,
    body: &tauri::ipc::InvokeBody,
) -> Result<(String, Vec<u8>), LibraryError> {
    let name = headers
        .get("x-ipod-filename")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| LibraryError {
            kind: "invalid",
            message: "Missing filename".into(),
        })?;
    let filename = percent_encoding::percent_decode_str(name)
        .decode_utf8()
        .map_err(|_| LibraryError {
            kind: "invalid",
            message: "Invalid filename".into(),
        })?
        .into_owned();
    let tauri::ipc::InvokeBody::Raw(bytes) = body else {
        return Err(LibraryError {
            kind: "invalid",
            message: "Expected binary MP3 data".into(),
        });
    };
    Ok((filename, bytes.clone()))
}

#[cfg(not(feature = "load-test"))]
#[tauri::command]
async fn import_song(
    store: tauri::State<'_, Arc<LibraryStore>>,
    request: tauri::ipc::Request<'_>,
) -> Result<ImportResult, LibraryError> {
    let (filename, bytes) = import_payload(&request)?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.access(|connection| database::import_song(connection, filename, bytes))
    })
    .await
    .map_err(|error| LibraryError {
        kind: "database",
        message: error.to_string(),
    })?
}

#[cfg(feature = "load-test")]
#[tauri::command]
async fn import_song(
    store: tauri::State<'_, Arc<LibraryStore>>,
    test: tauri::State<'_, Arc<load_test::Run>>,
    request: tauri::ipc::Request<'_>,
) -> Result<ImportResult, LibraryError> {
    let entered = std::time::Instant::now();
    let diagnostic = request
        .headers()
        .get("x-ipod-run-id")
        .and_then(|value| value.to_str().ok())
        .map(|run_id| {
            let sequence = request
                .headers()
                .get("x-ipod-sequence")
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse().ok())
                .unwrap_or(usize::MAX);
            load_test::Context {
                run_id: run_id.into(),
                sequence,
            }
        });
    let (filename, bytes) = import_payload(&request)?;
    let store = store.inner().clone();
    let test = test.inner().clone();
    if let Some(context) = &diagnostic {
        test.validate(context).map_err(load_test::error)?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let scheduling = entered.elapsed().as_secs_f64() * 1000.0;
        diagnostics::start();
        let result = store.access(|connection| database::import_song(connection, filename, bytes));
        let stages = diagnostics::finish();
        result.map(|mut result| {
            if let Some(context) = diagnostic {
                let timing = load_test::NativeTiming {
                    run_id: context.run_id,
                    sequence: context.sequence,
                    scheduling_ms: scheduling,
                    command_ms: entered.elapsed().as_secs_f64() * 1000.0,
                    stages,
                };
                if result.status == "imported" {
                    test.committed(entered);
                }
                result.diagnostics = Some(timing);
            }
            result
        })
    })
    .await
    .map_err(|error| load_test::error(error.to_string()))?
}

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(feature = "load-test")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        load_library,
        import_song,
        upload::set_upload_ready,
        load_test::load_test_config,
        load_test::load_test_begin,
        load_test::load_test_export,
    ]);
    #[cfg(not(feature = "load-test"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        load_library,
        import_song,
        upload::set_upload_ready
    ]);
    builder
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("ipod", |context, request, responder| {
            if context.webview_label() != "main" {
                responder.respond(
                    tauri::http::Response::builder()
                        .status(403)
                        .body(Vec::new())
                        .unwrap(),
                );
                return;
            }
            let store = context
                .app_handle()
                .state::<Arc<LibraryStore>>()
                .inner()
                .clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(media::serve(store.media_path(), request));
            });
        })
        .setup(|app| {
            #[cfg(not(feature = "load-test"))]
            let path = app.path().app_local_data_dir()?.join("library.sqlite3");
            #[cfg(feature = "load-test")]
            let path = {
                let run = load_test::Run::from_environment().map_err(std::io::Error::other)?;
                let path = run.directory.join("library.sqlite3");
                app.manage(Arc::new(run));
                path
            };
            app.manage(Arc::new(LibraryStore::new(path)));
            #[cfg(target_os = "macos")]
            overlay::float_over_full_screen_apps(app)?;
            tray::install(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                window.app_handle().exit(0);
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to launch the iPod desktop widget");
}

#[cfg(test)]
mod ipc_tests {
    use super::*;
    #[test]
    fn binary_upload_preserves_bytes_and_unicode_names_and_rejects_old_json_payloads() {
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert("x-ipod-filename", "Caf%C3%A9.mp3".parse().unwrap());
        let bytes = vec![0, 255, 1, 2];
        let (name, decoded) =
            decode_payload(&headers, &tauri::ipc::InvokeBody::Raw(bytes.clone())).unwrap();
        assert_eq!(name, "Café.mp3");
        assert_eq!(decoded, bytes);
        assert!(decode_payload(&headers, &tauri::ipc::InvokeBody::default()).is_err());
        headers.clear();
        assert!(decode_payload(&headers, &tauri::ipc::InvokeBody::Raw(bytes)).is_err());
    }
}
