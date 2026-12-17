# Initial MP3 import load test

This harness measures the existing desktop import pipeline before optimizing it. It does not change concurrency, MP3 storage, transaction settings, or when the library appears. Normal application builds retain their original IPC responses and production database path.

The baseline uses **1, 10, 50, and 100 new songs**, with three repetitions of each size. Success initially means correct imports/persistence and usable diagnostics; there is no arbitrary speed threshold. The measured path includes actual file selection, frontend file reads and binary-buffer preparation, Tauri IPC, Rust/Lofty, SQLite, media-URL creation, album grouping, and React presentation. The original preserved baseline used numeric arrays and full-audio replies; current production uses binary IPC and metadata-only replies. It is not a mocked web test or a native-only benchmark.

## Requirements and quick start

Use macOS, Python 3.10+, Node/Rust/Tauri prerequisites from the root README, and FFmpeg for fixture generation. No third-party Python packages are required. The runner also has Linux memory-query support, but this harness has not been desktop-tested on Linux or Windows.

From the project root:

```sh
npm run load-test:test
npm test
cargo test --features load-test --manifest-path src-tauri/Cargo.toml --lib
npm run load-test:fixtures
npm run load-test:build
npm run load-test:run
```

`load-test:build` creates an optimized **release** binary, embeds a frontend built with `VITE_IPOD_LOAD_TEST=1`, and enables the Rust `load-test` feature. On macOS it creates an app bundle so the native file picker and desktop accessibility tools can target the running application. It uses the separate `com.pocket-ipod.loadtest` application identifier. It saves the binary hash and source fingerprint to `perf/build.json`. The runner refuses a changed binary or changed source: finish edits and rebuild before collecting comparable results. Do not run `npm run build:desktop` between building the harness and testing; that would replace the binary with a normal build.

In the current workspace the Rust toolchain may require:

```sh
export CARGO_HOME=/private/tmp/ipod-cargo
export RUSTUP_HOME=/private/tmp/ipod-rustup
export PATH=/private/tmp/ipod-cargo/bin:$PATH
```

These are temporary local toolchain locations, not portable project prerequisites. A macOS sandbox that blocks Tauri file watching may require running the desktop build with permitted execution outside the sandbox. The harness does not relax its data isolation to work around this.

Close development tools and unrelated high-load applications before running. Keep power mode, hardware, fixture manifest, build profile, and procedure consistent for comparisons.

## Fixture corpus

The generator creates 100 four-minute, 192 kbps, 44.1 kHz stereo MP3 files. It encodes a generated sine tone once and remuxes distinct title/artist/album tags, producing unique complete-file hashes. This measures valid distinct files, not distinct real-world recordings. Ten songs form each album, with one consistent artist and album artist per album. Disc is 1; track numbers are 1–10.

Even-numbered songs contain a valid JPEG padded to 262,144 bytes using legal JPEG comment segments; odd-numbered songs have no artwork. Filenames are numbered and lexically stable. Tags and artwork are verified after import. Generated tones have no third-party recording rights dependency.

Outputs under `perf/fixtures/`:

- `corpus/`: all 100 MP3 files.
- `batch-001/`, `batch-010/`, `batch-050/`, `batch-100/`: hardlinks to the relevant corpus files; no extra copies of audio are needed for selection folders.
- `manifest.json`: exact source sizes/hashes, expected metadata/artwork hashes, generation parameters, and FFmpeg version.
- `base.mp3`, `cover.jpg`: generation inputs, outside selection folders.

Expect roughly 600 MB for the corpus and several additional GB for retained test databases. Generation is outside measured time. Existing output directories are never deleted or overwritten: reuse them or pass `--output` with a new path. The runner verifies corpus hashes before launching any measured run. Hardlinks require the batch folders to remain on the same filesystem as the corpus, as generated.

## Running the baseline

The runner performs one untimed warm-up, then these rotated repetitions:

| Repetition | Batch order |
|---|---|
| 1 | 1, 10, 50, 100 |
| 2 | 10, 50, 100, 1 |
| 3 | 50, 100, 1, 10 |

Each run gets a new UUID/timestamp suite directory and its own database. A new application process is launched every time. The application is cold; OS file caches are not flushed and may be warm.

For each run:

1. Wait for the terminal to announce **Ready** and print the selection-folder path. This occurs after the empty library has hydrated; startup time is recorded separately.
2. In the app, open MENU and click the upload control. In the file picker, navigate to the printed folder and select **all MP3s**. On macOS, Cmd+Shift+G can enter the folder path, followed by Cmd+A to select its songs.
3. Do not interact during the measured import. Timing begins when the file-input change handler receives the selection; manually navigating the picker is excluded.
4. The app exports buffered diagnostics after the updated library has had two animation frames to render. The runner records a final RSS sample and terminates this test app process after export. This deliberately does not time application shutdown or integrity checks.
5. The runner opens the test database read-only, verifies integrity, hashes, metadata, artwork, IDs, relationships and counts, and records actual SQLite settings.
6. It starts a new process against that same test database in **relaunch** mode. Saved metadata hydrates through the normal startup path; restored song/album IDs must match. In current test builds, an automated metadata-decode and midpoint-seek probe also checks the first and last media URLs without playing sound.
7. Outside timed measurement, open MENU and play the first and last imported songs. The terminal asks for `pass`, `fail`, or `skip`. To reach the last song, browse backwards to the final album while paused, start it, then skip to its last track. For a one-song run, the first and last are the same song.
8. The runner closes that test process, saves results, and advances to the next run. Failed/incomplete correctness or failed playback stops the suite with its artifacts retained.

`--skip-playback` avoids the terminal playback prompt and explicitly records **not performed**; it does not constitute a fully checked manual acceptance run. An incorrect/incomplete run is not silently replaced with a retry. Start another suite if you want a fresh repeat and retain both reports.

## Isolation and safeguards

The Rust feature is opt-in. A load-test binary **refuses to start without** `IPOD_LOAD_TEST_DIR` pointing to an existing directory with `run-config.json`. It never falls back to the production library. The runner creates this configuration itself:

```json
{"runId":"unique-run-id","count":10,"phase":"import"}
```

Initial-import mode refuses an existing `library.sqlite3`. Relaunch mode requires that database to exist. Normal builds ignore this environment variable, do not register diagnostic commands, and continue to use the normal app-local-data directory. The test capability overlay grants the diagnostic commands only to this build's main window.

The runner never deletes databases, resets the real library, or imports fixtures into production. Test directories are retained under ignored `perf/results/`. Remove only reviewed test-suite directories when you no longer need them. Do not point a manually launched load-test binary at a real library directory.

Stop conditions:

- Import exceeds ten minutes after the native begin marker.
- The system's free-memory indicator falls below 20%.
- The app exits before diagnostics are exported.
- Startup does not become ready after two minutes, or no selection/report arrives within twelve minutes.
- The operator interrupts the run.

Nonfixture names or the wrong file count are rejected by the test frontend before any file is read. Select exactly the numbered MP3s from the announced batch folder.

A stopped process is terminated, with a five-second grace period before forced kill. Results are marked incomplete; partial databases/logs and memory samples remain. Files are not deleted. The macOS guard uses `memory_pressure -Q`'s system-wide free percentage; Linux uses `MemAvailable/MemTotal`. These are OS indicators, not a claim of exact reclaimable RAM equivalence between platforms. If an indicator is unavailable it is recorded as unavailable; process RSS sampling still runs when possible.

## Timings and diagnostics

Timing hooks use monotonic clocks within each process. No JavaScript timestamp is subtracted from a Rust timestamp.

| Field / stage | Meaning |
|---|---|
| `totalMs` | File-selection handler entry through two animation frames after installing the batch result and clearing loading state. |
| `readMs` | `File.arrayBuffer()` read. |
| `prepareMs` | Preparing the binary Uint8Array view (original baseline: ordinary numeric-array conversion). |
| `ipcRoundTripMs` | `invoke` call through deserialized response. |
| `schedulingMs` | Native command entry through blocking-worker start. |
| `repository_lock_ms` | Time waiting to acquire the existing repository mutex. |
| `hash_ms` | Complete-file SHA-256 calculation. |
| `transaction_begin_ms` | Immediate-transaction acquisition. |
| `duplicate_lookup_ms` | Existing hash lookup. |
| `parse_ms` | Lofty MP3 metadata and embedded-picture parsing. |
| `inserts_ms` | Artist/album resolution and song BLOB insertion. |
| `reread_ms` | Joined retrieval of the inserted/existing song, metadata only (original baseline also included audio). |
| `commit_ms` | SQLite transaction commit. |
| `commandMs` | Native handler/worker work until the response is prepared, excluding subsequent JSON serialization/transport. |
| `transferResidualMs` | IPC round trip minus native command duration, clamped to zero; an **unattributed residual**, not pure IPC transport. |
| `hydrateMs` | Stable media-URL creation after the response (original baseline: Blob creation). |
| `groupMs` | Building and sorting the final album snapshot. |
| `presentationMs` | Library snapshot ready through final frontend presentation sample. |
| `firstCommitObservedMs` | Frontend receipt of the first imported response, relative to selection; an upper bound on first successful commit. |
| `nativeFirstCommitFromBeginMs` | Native begin-command receipt through observing the first committed import. This has a separate clock boundary from selection. |

A 100 ms frontend heartbeat records maximum/p95 event-loop delay and the number of pauses longer than 250 ms. Missing WebView helpers are not substituted with JavaScript heap size. File-level traces are kept in memory and exported once, not logged per file. The single native begin line lets the external watchdog start its deadline without cross-clock timing subtraction.

Memory is sampled once per second plus a completion sample using the app PID and attributable descendant WebKit helpers. Baseline is the last sample before native import start; peak/growth use that baseline and subsequent samples. Some macOS WebKit processes are XPC/reparented and cannot be reliably attributed through ancestry. Their RSS is **unavailable**, never zero. Native/WebView RSS are separate sampled resident-set metrics, not exact peaks or unique physical-memory totals.

Two animation frames approximate React presentation, not GPU pixels or the end of every decorative CSS animation. Keep MENU open after selecting files for the visual boundary to be meaningful. The optimized application publishes its first saved song immediately and subsequent snapshots about every 100 ms. `firstVisibleMs` records the first progress snapshot after two animation frames. The total timer still waits for the entire batch and final presentation.

## Results

Each suite contains:

- `suite.json`: hardware/OS/RAM/disk, source/binary fingerprints, build profile, fixture manifest and hash, cache policy.
- One folder per run with `run-config.json`, `ready.json`, application logs, `frontend.json`, `relaunch.json`, `result.json`, `summary.json`, `files.csv`, and `library.sqlite3` as available.
- `summary.json` and `REPORT.md`: aggregate/per-run duration, songs/s, source MiB/s, stage totals, latency distributions, memory, responsiveness, counts, integrity/relaunch results, and explicit playback status.

The read-only verifier checks stored audio against both source manifest and stored hash; names/artist/album/album artist/disc/track; embedded JPEG hash; UUIDv4 song IDs; exact filename coverage; expected artist/album/song counts; SQLite integrity and foreign keys; and restored/frontend IDs. `foreign_keys` is connection-local, so querying it on an independent read-only connection does not prove the writer enabled it; native constraint tests cover enforcement.

Warm-up and smoke runs are excluded from aggregate baseline statistics. Per-file p95 is omitted with fewer than 20 samples; aggregate per-size latency distributions combine repetitions. Report elapsed medians and ranges, not an unsupported speed claim from one run. Incomplete/incorrect runs remain visible and correct-run counts are separate from timing counts.

Regenerate reports without rerunning the app:

```sh
npm run load-test:report -- perf/results/SUITE-DIRECTORY
```

With no directory argument, the newest suite is used. Diagnostics intentionally omit audio/artwork byte payloads; the test export command rejects obvious media payload fields and reports larger than 2 MB. Results still contain synthetic filenames and SongIDs.

## Lightweight harness checks

Generate two one-second files instead of the baseline corpus:

```sh
npm run load-test:fixtures -- --smoke --output perf/smoke-fixtures
npm run load-test:build
npm run load-test:run -- --smoke --fixtures perf/smoke-fixtures --skip-playback
```

This runs one tiny import plus relaunch and is explicitly labeled **not a performance baseline**. The full runner refuses a smoke corpus without `--smoke`.

Validate FFmpeg output against the actual native parser/repository without opening the desktop UI:

```sh
IPOD_LOAD_TEST_FIXTURE_MANIFEST="$PWD/perf/smoke-fixtures/manifest.json" \
  cargo test --features load-test --manifest-path src-tauri/Cargo.toml \
  generated_fixture_roundtrip -- --ignored
```

The fixture roundtrip test is ignored by default because it needs a generated corpus. It is a native compatibility check, not end-to-end performance evidence. Unit tests cover trace gating/exports, import-stage collection, safe feature configuration, schedule rotation, reporting, missing-memory semantics, and corruption/metadata detection. No recorded benchmark numbers are invented by these checks.

## Comparing an optimization

Preserve the baseline suite and fixtures. Change the import implementation, run correctness tests, rebuild with `load-test:build`, and repeat the same suite on the same machine. Compare total durations, per-stage totals, memory growth and stalls, and correctness together. An optimization that drops songs, changes deduplication/grouping, weakens commit guarantees, or changes the fixture/build conditions is not an equivalent speed comparison.

## Native profiling and saved-library startup

When file-picker automation is unavailable, keep native profiling explicitly separate from end-to-end import claims:

```sh
IPOD_LOAD_TEST_FIXTURE_MANIFEST="$PWD/perf/fixtures/manifest.json" \
IPOD_LOAD_TEST_PROFILE_DIR="$PWD/perf/native-profile-NEW" \
  cargo test --release --features load-test --manifest-path src-tauri/Cargo.toml \
  repository_load_profile -- --ignored --nocapture
```

The new output directory must not exist. This executes all four sizes with three rotated repetitions, retaining the databases and measurements. It times file reads, repository imports, response serialization, reopening, and startup serialization. Serialization writes to a counting sink: payload lengths are exact, but actual encoded-buffer allocation, IPC, JavaScript and presentation are excluded. Do not label these figures full application import times.

Measure real saved-library WebView hydration without a picker using those databases:

```sh
python3 scripts/load-test/restart.py \
  --binary src-tauri/target/release/bundle/macos/iPod.app/Contents/MacOS/pocket-ipod \
  --databases perf/native-profile-NEW --output perf/startup-NEW
```

This copies each saved database before launching a fresh process, records actual React startup hydration and OS memory samples, and exports first/last media metadata/seek probe outcomes where supported by the build. The timer excludes process boot before React's effect and the media probes. It stops the suite on an incomplete startup or wrong count. Source/binary fingerprints and the scope are saved with the results. An old preserved baseline binary can be supplied explicitly; do not compare its source identity to the current source as if they were the same build.

The initial desktop import attempts were excluded because native desktop control timed out and one selection did not match the synthetic corpus. These are retained as incomplete/invalid reports, not reported as a successful 12-run desktop baseline. See [PERFORMANCE.md](../../PERFORMANCE.md) for actual measurements and their limits.
