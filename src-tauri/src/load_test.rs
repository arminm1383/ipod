use crate::database::LibraryError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Instant,
};

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub run_id: String,
    pub count: usize,
    pub phase: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    pub run_id: String,
    pub sequence: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTiming {
    pub run_id: String,
    pub sequence: usize,
    pub scheduling_ms: f64,
    pub command_ms: f64,
    pub stages: BTreeMap<String, f64>,
}

pub struct Run {
    pub directory: PathBuf,
    pub config: Config,
    first: Mutex<Option<(Instant, Option<f64>)>>,
}

pub fn error(message: String) -> LibraryError {
    LibraryError {
        kind: "database",
        message,
    }
}

impl Run {
    pub fn from_environment() -> Result<Self, String> {
        // A load-test binary must never fall back to the real library.
        let directory = std::env::var_os("IPOD_LOAD_TEST_DIR")
            .ok_or("IPOD_LOAD_TEST_DIR is required for a load-test build")?;
        Self::open(PathBuf::from(directory))
    }

    fn open(directory: PathBuf) -> Result<Self, String> {
        let directory = directory.canonicalize().map_err(|e| e.to_string())?;
        let config: Config = serde_json::from_slice(
            &std::fs::read(directory.join("run-config.json")).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        if config.run_id.is_empty()
            || !matches!(config.phase.as_str(), "import" | "relaunch")
            || config.count == 0
        {
            return Err("Invalid load-test configuration".into());
        }
        if config.phase == "import" && directory.join("library.sqlite3").exists() {
            return Err("Initial import requires a fresh test directory".into());
        }
        if config.phase == "relaunch" && !directory.join("library.sqlite3").is_file() {
            return Err("Relaunch requires the saved test database".into());
        }
        Ok(Self {
            directory,
            config,
            first: Mutex::new(None),
        })
    }

    pub fn validate(&self, context: &Context) -> Result<(), String> {
        if context.run_id != self.config.run_id || context.sequence >= self.config.count {
            return Err("Load-test context does not match this run".into());
        }
        Ok(())
    }

    pub fn committed(&self, entered: Instant) {
        let mut first = self.first.lock().unwrap();
        let (start, committed) = first.get_or_insert((entered, None));
        if committed.is_none() {
            *committed = Some(start.elapsed().as_secs_f64() * 1000.0);
        }
    }
}

#[tauri::command]
pub fn load_test_config(test: tauri::State<'_, Arc<Run>>) -> Result<Config, LibraryError> {
    std::fs::write(
        test.directory.join("ready.json"),
        serde_json::to_vec(&json!({"runId": test.config.run_id, "pid": std::process::id()}))
            .unwrap(),
    )
    .map_err(|e| error(e.to_string()))?;
    Ok(test.config.clone())
}

#[tauri::command]
pub fn load_test_begin(test: tauri::State<'_, Arc<Run>>) {
    *test.first.lock().unwrap() = Some((Instant::now(), None));
    println!("IPOD_LOAD_TEST_STARTED");
}

#[tauri::command]
pub fn load_test_export(
    test: tauri::State<'_, Arc<Run>>,
    mut report: Value,
) -> Result<(), LibraryError> {
    if !report.is_object()
        || report.get("runId").and_then(Value::as_str) != Some(test.config.run_id.as_str())
    {
        return Err(error("Mismatched report run ID".into()));
    }
    // Diagnostics contain timings/IDs, never the SavedSong audio or artwork payload.
    let text = serde_json::to_string(&report).map_err(|e| error(e.to_string()))?;
    if text.len() > 2_000_000 || text.contains("\"bytes\"") || text.contains("\"audio\"") {
        return Err(error(
            "Report is oversized or contains media payload fields".into(),
        ));
    }
    report["nativeFirstCommitFromBeginMs"] = json!(test
        .first
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|(_, elapsed)| *elapsed));
    let name = if test.config.phase == "relaunch" {
        "relaunch.json"
    } else {
        "frontend.json"
    };
    let target = test.directory.join(name);
    let temporary = target.with_extension("tmp");
    std::fs::write(&temporary, serde_json::to_vec_pretty(&report).unwrap())
        .map_err(|e| error(e.to_string()))?;
    std::fs::rename(temporary, target).map_err(|e| error(e.to_string()))?;
    println!("IPOD_LOAD_TEST_FINISHED");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn test_build_requires_explicit_config_and_refuses_existing_initial_database() {
        let directory =
            std::env::temp_dir().join(format!("ipod-load-config-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        assert!(Run::open(directory.clone()).is_err());
        std::fs::write(
            directory.join("run-config.json"),
            r#"{"runId":"test","count":1,"phase":"import"}"#,
        )
        .unwrap();
        let run = Run::open(directory.clone()).unwrap();
        assert!(run
            .validate(&Context {
                run_id: "other".into(),
                sequence: 0
            })
            .is_err());
        assert!(run
            .validate(&Context {
                run_id: "test".into(),
                sequence: 1
            })
            .is_err());
        std::fs::write(directory.join("library.sqlite3"), b"existing").unwrap();
        assert!(Run::open(directory.clone()).is_err());
        std::fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn native_stage_recording_contains_only_durations() {
        crate::diagnostics::start();
        crate::diagnostics::measure("parse_ms", || 42);
        let stages = crate::diagnostics::finish();
        assert_eq!(stages.len(), 1);
        assert!(stages["parse_ms"] >= 0.0);
        assert!(crate::diagnostics::finish().is_empty());
    }

    #[test]
    #[ignore = "requires fixtures generated outside measured time"]
    fn generated_fixture_roundtrip() {
        let path = std::env::var("IPOD_LOAD_TEST_FIXTURE_MANIFEST")
            .expect("set the fixture manifest path");
        let manifest: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let directory =
            std::env::temp_dir().join(format!("ipod-generated-check-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let store = crate::database::LibraryStore::new(directory.join("library.sqlite3"));
        for fixture in manifest["songs"].as_array().unwrap() {
            let name = fixture["filename"].as_str().unwrap();
            let bytes = std::fs::read(
                std::path::Path::new(&path)
                    .parent()
                    .unwrap()
                    .join("corpus")
                    .join(name),
            )
            .unwrap();
            let result = store
                .access(|connection| crate::database::import_song(connection, name.into(), bytes))
                .unwrap();
            assert_eq!(result.status, "imported");
            assert_eq!(
                result.track.metadata.title,
                fixture["title"].as_str().unwrap()
            );
            assert_eq!(
                result.track.metadata.artist,
                fixture["artist"].as_str().unwrap()
            );
            assert_eq!(
                result.track.metadata.album,
                fixture["album"].as_str().unwrap()
            );
            assert_eq!(
                result.track.metadata.album_artist.as_deref(),
                fixture["albumArtist"].as_str()
            );
            assert_eq!(
                result.track.metadata.disc_number,
                Some(fixture["discNumber"].as_u64().unwrap() as u32)
            );
            assert_eq!(
                result.track.metadata.track_number,
                Some(fixture["trackNumber"].as_u64().unwrap() as u32)
            );
            assert_eq!(
                result.track.has_cover,
                fixture["artworkBytes"].as_u64().unwrap() > 0
            );
        }
        drop(store);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
