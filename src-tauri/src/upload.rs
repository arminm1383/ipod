//! A native picker for tray-menu uploads. Selected paths never cross the IPC boundary.
use crate::database::{self, ImportResult, LibraryStore};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::{menu::MenuItem, Emitter, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

pub const EVENT: &str = "tracks-upload";

#[derive(Default)]
struct Availability {
    ready: AtomicBool,
    busy: AtomicBool,
}
impl Availability {
    fn enabled(&self) -> bool {
        self.ready.load(Ordering::SeqCst) && !self.busy.load(Ordering::SeqCst)
    }
    fn begin(&self) -> bool {
        self.ready.load(Ordering::SeqCst)
            && self
                .busy
                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
    }
}

pub struct UploadMenu {
    item: MenuItem<tauri::Wry>,
    state: Availability,
}
impl UploadMenu {
    pub fn new(item: MenuItem<tauri::Wry>) -> Self {
        Self {
            item,
            state: Availability::default(),
        }
    }
    pub fn begin(&self) -> bool {
        if !self.state.begin() {
            return false;
        }
        let _ = self.item.set_enabled(false);
        true
    }
    pub(crate) fn finish(&self) {
        self.state.busy.store(false, Ordering::SeqCst);
        let _ = self.item.set_enabled(self.state.enabled());
    }
    fn set_ready(&self, ready: bool) -> Result<(), String> {
        self.state.ready.store(ready, Ordering::SeqCst);
        self.item
            .set_enabled(self.state.enabled())
            .map_err(|error| error.to_string())
    }
}

#[tauri::command]
pub fn set_upload_ready(
    state: tauri::State<'_, Arc<UploadMenu>>,
    ready: bool,
) -> Result<(), String> {
    state.set_ready(ready)
}

#[derive(Default)]
struct Batch {
    results: Vec<ImportResult>,
    skipped: usize,
    duplicates: usize,
    error: String,
}

#[derive(serde::Serialize)]
struct Feedback<'a> {
    kind: &'static str,
    results: &'a [ImportResult],
    skipped: usize,
    duplicates: usize,
    error: &'a str,
    cancelled: bool,
}

fn emit(window: &WebviewWindow, kind: &'static str, batch: &Batch, start: usize, cancelled: bool) {
    let _ = window.emit(
        EVENT,
        &Feedback {
            kind,
            results: &batch.results[start..],
            skipped: batch.skipped,
            duplicates: batch.duplicates,
            error: &batch.error,
            cancelled,
        },
    );
}

pub fn pick(
    app: &tauri::AppHandle,
    window: WebviewWindow,
    store: Arc<LibraryStore>,
    menu: Arc<UploadMenu>,
) {
    emit(&window, "started", &Batch::default(), 0, false);
    app.dialog()
        .file()
        .set_title("Upload Tracks")
        .add_filter("MP3 audio", &["mp3"])
        .set_parent(&window)
        .pick_files(move |selection| {
            tauri::async_runtime::spawn_blocking(move || {
                let cancelled = selection.is_none();
                let mut last_emit = Instant::now();
                let mut emitted = 0;
                let paths = selection
                    .unwrap_or_default()
                    .into_iter()
                    .map(|file| file.into_path().ok());
                let batch = import_paths(&store, paths, |batch| {
                    if emitted == 0 || last_emit.elapsed() >= Duration::from_millis(100) {
                        emit(&window, "progress", batch, emitted, false);
                        emitted = batch.results.len();
                        last_emit = Instant::now();
                    }
                });
                // Replay the complete small metadata batch at the end, also healing a frontend reload.
                menu.finish();
                emit(&window, "finished", &batch, 0, cancelled);
            });
        });
}

fn import_paths(
    store: &LibraryStore,
    paths: impl IntoIterator<Item = Option<PathBuf>>,
    mut progress: impl FnMut(&Batch),
) -> Batch {
    let mut batch = Batch::default();
    for path in paths {
        let Some(path) = path else {
            batch.skipped += 1;
            continue;
        };
        if !path
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("mp3"))
        {
            batch.skipped += 1;
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else {
            batch.skipped += 1;
            continue;
        };
        let filename = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        match store.access(|connection| database::import_song(connection, filename, bytes)) {
            Ok(result) => {
                if result.status == "duplicate" {
                    batch.duplicates += 1;
                }
                batch.results.push(result);
                progress(&batch);
            }
            Err(error) if error.kind == "invalid" => batch.skipped += 1,
            Err(error) => {
                batch.error = error.message;
                break;
            }
        }
    }
    batch
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loading_or_an_open_picker_prevents_a_second_upload() {
        let state = Availability::default();
        assert!(!state.begin());
        state.ready.store(true, Ordering::SeqCst);
        assert!(state.begin());
        assert!(!state.enabled());
        assert!(!state.begin());
        state.busy.store(false, Ordering::SeqCst);
        assert!(state.enabled());
        state.ready.store(false, Ordering::SeqCst);
        assert!(!state.enabled());
    }
    #[test]
    fn native_selection_uses_existing_import_rules_and_reports_duplicates_and_skips() {
        let directory =
            std::env::temp_dir().join(format!("ipod-native-upload-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let audio = include_bytes!("../tests/fixtures/tone.mp3");
        for filename in ["one.mp3", "duplicate.MP3"] {
            std::fs::write(directory.join(filename), audio).unwrap();
        }
        std::fs::write(directory.join("bad.mp3"), b"not MP3").unwrap();
        std::fs::write(directory.join("not-a-song.txt"), b"text").unwrap();
        let store = LibraryStore::new(directory.join("library.sqlite3"));
        let mut notifications = 0;
        let batch = import_paths(
            &store,
            ["one.mp3", "duplicate.MP3", "bad.mp3", "not-a-song.txt"]
                .map(|name| Some(directory.join(name))),
            |_| notifications += 1,
        );
        assert_eq!(batch.results.len(), 2);
        assert_eq!(batch.duplicates, 1);
        assert_eq!(batch.skipped, 2);
        assert!(batch.error.is_empty());
        assert_eq!(notifications, 2);
        assert_eq!(batch.results[0].track.id, batch.results[1].track.id);
        assert_eq!(
            store
                .access(|connection| database::load_library(connection))
                .unwrap()
                .len(),
            1
        );
        let cancelled = import_paths(&store, [], |_| panic!("cancelled picker has no progress"));
        assert!(cancelled.results.is_empty());
        drop(store);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
