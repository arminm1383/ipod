# Import and startup performance

Updated December 16, 2026. This records measured bottlenecks, the implemented changes, and the boundaries of the evidence.

## Implemented architecture

- Startup and import replies contain metadata only. Audio/artwork stay in SQLite and are never expanded into JSON numeric arrays.
- Migration 2 adds a covering `songs_library` index. Startup scans this small index and joins artist/album names instead of walking large audio overflow pages. Existing SongIDs, MP3s and artwork remain intact; no re-import or data reset is needed.
- An asynchronous `ipod:` protocol serves audio and artwork by validated song UUID over read-only SQLite connections. GET, HEAD, single byte ranges, suffix ranges and seek requests are supported. It exposes no filesystem paths and returns appropriate missing/invalid-range errors.
- Imports send a raw Uint8Array with a percent-encoded `x-ipod-filename` header. Native replies no longer reread and return the MP3. Hash deduplication and per-song transactional durability remain unchanged.
- The first saved track is published immediately, followed by snapshots about every 100 ms, so playback can begin while the remaining files import. Stable track objects and IDs preserve the current song during regrouping.
- Audio preloads metadata rather than deliberately hydrating the entire saved collection. Album covers load on demand through the media protocol. The existing MENU/playback interaction remains unchanged.

## Controlled native results

A generated corpus of 100 four-minute, 192 kbps MP3s (about 569 MiB total, half with 256 KiB artwork) was tested at 1, 10, 50, and 100 files, with three rotated repetitions at each size. These are release-profile measurements on the same machine and corpus, with potentially warm OS caches.

| Songs | Native import before / after (ms) | Native restart query + serialization before / after (ms) | Startup JSON before / after (bytes) |
|---|---|---|---|
| 1 | 35.60 / 29.45 | 6.80 / 0.17 | 20,104,419 / 347 |
| 10 | 349.38 / 270.70 | 70.27 / 0.17 | 211,414,810 / 3,457 |
| 50 | 1670.75 / 1268.36 | 390.34 / 0.23 | 1,057,074,046 / 17,281 |
| 100 | 3005.77 / 2497.43 | 909.14 / 0.30 | 2,114,148,091 / 34,561 |

The original 100-song startup response was about **2.11 GB of JSON**; it is now **34,561 bytes**. Removing audio from the query was the largest payload improvement. Adding the covering index then reduced the metadata-only native query from roughly 185 ms to about 0.3 ms at 100 songs.

**Scope:** native import measures repository work, not the file picker, frontend read, incoming IPC, JavaScript, or rendering. Response/startup serialization writes to a counting sink: byte counts are exact, but encoded-buffer allocation is excluded. Do not interpret the native timings as complete desktop upload or application launch times.

## Real desktop restart checks

The preserved old release binary was also run through actual WebView startup on isolated copies of the generated databases. One song hydrated in 173 ms and ten in 2,343 ms. The 50-song run was stopped when the OS free-memory indicator fell below the prescribed 20% guard. Larger baseline values were not fabricated or extrapolated.

The automated restart harness measures from the React startup effect through retrieval, IPC and frontend library construction; it excludes OS/process boot. Current test builds also decode metadata and seek to the midpoint of the first and last songs without playing sound, verifying the media path independently of manual audible playback.

Fresh optimized desktop results, raw samples, probe outcomes and limits are written to [perf/PERFORMANCE_RESULTS.md](perf/PERFORMANCE_RESULTS.md) and [perf/startup-indexed/REPORT.md](perf/startup-indexed/REPORT.md) when the checks run. The full native traces/databases are retained under ignored `perf/native-baseline/` and `perf/native-indexed/`.

## End-to-end import test status

The real desktop initial-import attempts were not accepted as a baseline: native desktop control timed out and a selection did not match the generated corpus. The harness retained those reports as invalid/incomplete and stopped. They are not used for the numbers above. The test frontend now rejects mismatched counts/names before reading or importing anything.

The supervised 12-run desktop import procedure remains available in [the load-test guide](scripts/load-test/README.md). It should be completed to quantify total incoming binary IPC and file-read gains and to check manual sound playback. Mock tests and native profiling are not substituted for that evidence.

## Reproduction and interpretation

See the guide for fixture generation, isolated feature builds, fresh directories, memory guards, CSV/JSON/Markdown reports and correctness checks. Native profiles use `repository_load_profile`; saved-library runs use `scripts/load-test/restart.py`. Summarize retained results with:

```sh
python3 scripts/load-test/compare.py --verify
```

The verifier reads every baseline/final native database outside timed measurement to check MP3 hashes, metadata, artwork, counts, UUIDs, SQLite integrity and foreign keys. The report separates native results from real desktop results and retains incomplete runs.

No SQLite synchronous setting was weakened, and no production library was cleared or used as a fixture database. First launch of a version-1 library performs the one-time index backfill transaction; steady-state measurements use already-upgraded databases. Test-only environment path overrides and diagnostics remain absent from normal builds.

Remaining work: validate a clean desktop import baseline, manual audible playback and other operating systems; measure complete process launch separately if it becomes the next bottleneck. Very large libraries may eventually need metadata pagination or carousel virtualization, but removing audio-sized startup work comes first.
