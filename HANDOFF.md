# iPod project handoff

**Snapshot:** December 16, 2026. **App version:** 0.1.0. **Audience:** the next engineer or agent working on this repository.

This document describes the current working tree, including uncommitted changes. It is a technical handoff, not a claim that all behavior has been validated on a released desktop build. Source files and lockfiles remain authoritative when code changes after this snapshot.

**Load-test addendum:** The project now includes an opt-in `load-test` release build, cross-layer import timing hooks, synthetic fixture generation, a supervised desktop runner, and CSV/JSON/Markdown reporting. See [the complete load-test guide](scripts/load-test/README.md). Only the load-test feature accepts a configured test database directory; normal builds retain the fixed production path and command responses. Artifacts live under ignored `perf/`. The original verification snapshot below predates this addition.

**Performance architecture addendum (supersedes the storage/IPC descriptions in the original snapshot):** Startup now returns indexed metadata only. Migration 2 adds a covering `songs_library` index without replacing songs or copying audio. Imports send raw binary IPC with `x-ipod-filename` instead of a JSON byte array, and both import/load replies omit audio/artwork bytes and expose `hasCover`. The adapter builds `ipod:` media URLs; an asynchronous native protocol reads BLOBs on demand over separate read-only connections and supports HEAD/byte ranges. The first imported song is published immediately, followed by throttled progress snapshots. No schema reset, change of SongID, extracted MP3 folder, or relaxed filesystem scope is required. See [PERFORMANCE.md](PERFORMANCE.md) and the [load-test guide](scripts/load-test/README.md) for measurement scope, reproduction, and the current interfaces. The detailed body below remains the original handoff snapshot, not a claim that the former Blob-based startup is current.

**Album-matching addendum:** Schema 3 preserves original album-artist tag evidence, consolidates supported guest-credit album splits, and stores durable retired-ID redirects. See [ALBUM_MATCHING.md](ALBUM_MATCHING.md) for exact inference rules, migration/rollback behavior, import-order handling, and the tested repair of the two reported albums. Complete song credits, IDs and audio remain unchanged; the metadata-only startup architecture is retained.

## Contents

1. [Project and product decisions](#1-project-and-product-decisions)
2. [User experience](#2-user-experience)
3. [Architecture and repository map](#3-architecture-and-repository-map)
4. [Startup, import, and shutdown](#4-startup-import-and-shutdown)
5. [SQLite schema and identity](#5-sqlite-schema-and-identity)
6. [Metadata and album organization](#6-metadata-and-album-organization)
7. [Native commands and frontend contracts](#7-native-commands-and-frontend-contracts)
8. [Playback and navigation](#8-playback-and-navigation)
9. [Screen animation, styling, and assets](#9-screen-animation-styling-and-assets)
10. [Desktop configuration and security](#10-desktop-configuration-and-security)
11. [Dependencies, setup, and builds](#11-dependencies-setup-and-builds)
12. [Testing and verification](#12-testing-and-verification)
13. [Operations, troubleshooting, and data care](#13-operations-troubleshooting-and-data-care)
14. [Known limitations and next work](#14-known-limitations-and-next-work)
15. [Working-tree handoff and change guidance](#15-working-tree-handoff-and-change-guidance)

## 1. Project and product decisions

The project is a small, floating desktop music player inspired by an iPod. React renders the widget inside a Tauri system WebView; Rust handles native commands, MP3 metadata, and a persistent SQLite library. Playback uses the WebView's HTML audio implementation.

The important decisions already made with the user are:

- SQLite is the source of truth for songs, including the actual MP3 bytes and embedded artwork. The implementation does **not** keep only paths to external audio files.
- Launching restores database contents into the frontend's in-memory library. “Populate the local file system” was clarified to mean this in-memory view; no Music folder is extracted from the database.
- Each song has its own generated UUIDv4 SongID. Artist and Album are foreign keys into dedicated tables.
- A separate SHA-256 hash of the entire MP3 file prevents byte-identical duplicates. IDs are not derived from titles or hashes.
- Different encodings, tag edits, recordings, and album releases remain distinct imported tracks when their bytes differ. This is a local track identity foundation, not Spotify catalog matching or acoustic fingerprinting.
- AlbumID drives carousel grouping. Album title alone must never merge unrelated artists' albums.
- Closing releases playback resources and session memory while keeping SQLite records and audio intact.
- The current UI opens its screen only through MENU. Playback controls continue to function while the screen is closed.

### Storage evolution

The initial committed version scanned a persistent app-managed Music folder and streamed files through Tauri's asset protocol. A subsequent iteration used only session memory and lost imported copies on exit. The current working tree replaces that approach with SQLite persistence while keeping an in-memory playback view.

Do not restore the old folder scan or session-only clearing behavior accidentally. Older Music/Artwork folders are not imported automatically, read during startup, or deleted. Users can select their old MP3s through Add MP3s.

There is no server, account system, cloud sync, streaming-service integration, or required API key.

## 2. User experience

### Window and controls

- A transparent, frameless, fixed 266 × 256 logical-pixel window floats above other windows and is configured to appear on all workspaces.
- The four controls, left to right, are MENU, Rewind, Play/Pause, and Fast forward.
- The screen starts closed. MENU toggles it; hovering, focusing, pressing playback controls, and changing playback state do not open it.
- The screen remains mounted while hidden, with `aria-hidden` and `inert` applied. Closing it does not stop music.
- MENU remains usable with an empty library. Playback buttons are disabled until at least one album exists.
- Dragging noninteractive widget content moves the native window. Elements marked `data-interactive` suppress that behavior. Covers are display-only, not clickable album selectors or scroll targets.
- Closing the native window exits the application. No custom File/Open Music Folder menu remains in Rust; quit/menu availability otherwise follows the platform and Tauri defaults.

### Library and importing

Open MENU to reach Add MP3s. The file input accepts multiple `.mp3` / `audio/mpeg` selections. Imports are disabled during startup loading and while another batch is running. The input value is reset after selection so a file can be selected again.

A successful import is available immediately and survives subsequent launches, even if its original source file is moved or removed. Unsupported extensions, unreadable source files, and invalid MP3 content are skipped. Exact duplicates are reported separately as “already in library.” Counters describe the latest batch, not lifetime totals.

Startup database errors show “Library unavailable” and a detailed alert; imports remain disabled because the library has not initialized. There is no in-window retry action: reopening/reloading is currently necessary after correcting the cause. An import database error stops that batch but retains previously successful songs and allows a later import attempt.

### Browsing and playback

When paused, rewind/fast forward browse albums. Play starts the centered album's first track, or resumes the current paused track if its album is still selected. While playing, quick presses select adjacent tracks, crossing album boundaries and wrapping from the last album to the first. Natural endings follow the same forward order.

Holding a seek button for 450 ms while playing seeks five seconds in that direction immediately, then every 250 ms until release. Releasing a hold does not also skip a track. These holds are pointer-based; ordinary button keyboard activation produces a quick skip/browse action.

Pause returns the screen to Cover Flow. Now Playing shows title, artist, album, album artwork, and a progress bar. Playback and MENU state are independent. Neither playback position nor the open/closed screen state is saved across launches.

## 3. Architecture and repository map

```mermaid
flowchart LR
    F[Selected MP3] --> J[Frontend library adapter]
    J -->|import_song: filename + bytes| R[Rust repository + Lofty]
    R --> D[(SQLite: metadata, audio, artwork)]
    D -->|load_library on launch| J
    J --> A[Album groups and React state]
    J --> B[Audio/artwork Blob URLs]
    B --> P[HTML Audio playback]
    A --> U[Cover Flow / Now Playing]
```

### Frontend files

| File | Responsibility |
|---|---|
| [src/main.jsx](src/main.jsx) | React root in StrictMode; global stylesheet import. |
| [src/App.jsx](src/App.jsx) | Startup hydration, import UI, selection, MENU state, carousel transforms, window dragging, composition. |
| [src/library.js](src/library.js) | Native-command adapter; session track Map; Blob URL creation/disposal; import counts/errors; grouped snapshots. |
| [src/albums.js](src/albums.js) | Album grouping, natural sorting, cross-album track advancement. |
| [src/usePlayback.js](src/usePlayback.js) | Owns one Audio element, listeners, play/pause, time/duration, seeks, cleanup, playback errors. |
| [src/SkipButton.jsx](src/SkipButton.jsx) | Pointer capture, long-press timing, repeated seeking, click suppression, forward/rewind assets. |
| [src/NowPlaying.jsx](src/NowPlaying.jsx) | Track details, album artwork, bounded progress and accessible elapsed/total time. |
| [src/WidgetSurface.jsx](src/WidgetSurface.jsx) | MENU-origin screen morph using Web Animations; open/closing phases; hidden-screen accessibility. |
| [style.css](style.css) | All widget, carousel, controls, timeline, animation content staging, status/error styles. |
| [src/assets](src/assets) | SVG control exports, MENU label, placeholder cover, asset provenance notes. |
| `src/*.test.js`, `src/*.test.jsx`, `src/test-setup.js` | Vitest/Testing Library tests and browser/media mocks. |

### Native and build files

| File | Responsibility |
|---|---|
| [src-tauri/src/main.rs](src-tauri/src/main.rs) | Calls library `run()`; hides the Windows console in nondebug builds. |
| [src-tauri/src/lib.rs](src-tauri/src/lib.rs) | Tauri builder, repository state, IPC commands, blocking workers, exit on close. |
| [src-tauri/src/library.rs](src-tauri/src/library.rs) | MP3 byte parsing and metadata/cover transfer types; no filesystem parsing. |
| [src-tauri/src/database.rs](src-tauri/src/database.rs) | Connection ownership, migrations, normalization, transactional imports, joined retrieval, native repository tests. |
| [src-tauri/migrations/001_library.sql](src-tauri/migrations/001_library.sql) | Complete initial artists/albums/songs schema and indexes. |
| [src-tauri/Cargo.toml](src-tauri/Cargo.toml), `Cargo.lock` | Rust package, dependency declarations and resolved dependency graph. |
| [src-tauri/build.rs](src-tauri/build.rs) | Calls `tauri_build::build()`. |
| [src-tauri/tauri.conf.json](src-tauri/tauri.conf.json) | App identity, window settings, CSP, dev/build hooks, bundle icons and targets. |
| [src-tauri/capabilities/main.json](src-tauri/capabilities/main.json) | Permissions for the `main` window. |
| [src-tauri/permissions/library.toml](src-tauri/permissions/library.toml) | Allows `load_library` and `import_song`. |
| [src-tauri/tests/fixtures](src-tauri/tests/fixtures) | Generated test MP3 and regeneration notes. |
| [src-tauri/icons](src-tauri/icons) | SVG source and PNG/ICO/ICNS bundle icons. |
| [package.json](package.json), `package-lock.json` | npm scripts, frontend packages and resolved dependency graph. |
| [vite.config.js](vite.config.js) | React plugin, dev server, build targets, jsdom test configuration. |
| [index.html](index.html) | HTML shell and React entrypoint. |
| [README.md](README.md) | Short user/developer introduction; see documentation discrepancies below. |

Generated/ignored directories include `node_modules/`, `dist/`, `src-tauri/target/`, and `src-tauri/gen/schemas/`. Do not treat existing artifacts as proof that the latest source was bundled.

## 4. Startup, import, and shutdown

### Startup

1. Tauri computes `app_local_data_dir()/library.sqlite3` and registers `Arc<LibraryStore>` as managed state. The connection is not opened in setup.
2. React mounts App, initially loading with MENU closed, and creates a session adapter with `createLibrary()`.
3. The adapter invokes `load_library`. A blocking worker acquires the repository mutex.
4. The repository lazily creates the parent directory, opens SQLite, configures a five-second busy timeout and foreign keys, and applies/checks the schema migration.
5. A joined query returns all songs, credited artists, albums, album artists, audio bytes, and optional artwork, ordered by song rowid.
6. The adapter creates audio/artwork Blob URLs and stores hydrated tracks in a Map keyed by SongID. It builds sorted album groups for React.
7. App installs the result and enables imports. Playback is initially paused; opening MENU reveals the library.

StrictMode can mount/clean up effects more than once during development. Session identity checks prevent stale asynchronous results from replacing current React state. Disposed adapters ignore pending responses and do not allocate new Blob URLs. An already-dispatched native import is not canceled by frontend disposal; its transaction can still persist a song.

### Import

1. Read each selected file sequentially with `arrayBuffer()`. Convert bytes to a numeric array for IPC.
2. Rust computes the complete-file SHA-256 hash and begins an immediate transaction under the repository mutex.
3. If the hash exists, fetch the existing saved song and return `duplicate`; do not generate another persistent identity or replace metadata.
4. Otherwise, Lofty probes the bytes and requires MPEG file type. Invalid content returns an `invalid` error.
5. Resolve/create the credited artist and album artist, resolve/create the normalized album, and insert song metadata, bytes, and optional cover.
6. Read the joined saved track and commit before returning `imported`. Transaction failures roll back song and newly created related records together.
7. The adapter adds only unseen SongIDs, preserving existing hydrated track object references and URLs. Rebuild album arrays without rebuilding existing track objects.
8. App remaps playing and selected positions by SongID/AlbumID so alphabetic insertion does not restart or switch playback.

Each file has its own transaction; the entire batch is not atomic. Invalid files allow the batch to continue. A database error stops further imports and returns the successfully accumulated snapshot plus the error.

### Shutdown

React cleanup clears the session Map and revokes all audio/artwork URLs. The playback hook pauses the Audio element, removes its source/listeners, and reloads it to release media resources. Native process teardown drops the connection; window close requests call `exit(0)`. No song-deletion SQL is issued during cleanup.

## 5. SQLite schema and identity

### Location and lifecycle

- Filename: `library.sqlite3`.
- Location: Tauri's platform-specific application-local-data directory for `com.pocket-ipod.desktop`.
- On macOS: `~/Library/Application Support/com.pocket-ipod.desktop/library.sqlite3`.
- The database is outside the app bundle and normally survives rebuilding/replacing the app.
- No environment variable or frontend argument overrides its production path.
- Windows/Linux use Tauri's platform path resolution; those platforms have not been smoke-tested here.
- SQLite is bundled through rusqlite; users do not need a separate database server or sqlite command-line tool.

### Relationships

```mermaid
erDiagram
    ARTISTS ||--o{ SONGS : credited_artist
    ARTISTS ||--o{ ALBUMS : album_artist
    ALBUMS ||--o{ SONGS : contains
```

### `artists`

| Column | Definition |
|---|---|
| `artist_id` | TEXT PRIMARY KEY NOT NULL; generated UUIDv4. |
| `name` | TEXT NOT NULL; first inserted display spelling. |
| `normalized_name` | TEXT NOT NULL UNIQUE; local artist identity key. |

A song's full credited artist string is one artist record. There is no many-to-many credit model. Two real artists sharing the same normalized name cannot currently be distinguished.

### `albums`

| Column | Definition |
|---|---|
| `album_id` | TEXT PRIMARY KEY NOT NULL; generated UUIDv4. |
| `name` | TEXT NOT NULL; whitespace-collapsed display title. |
| `normalized_name` | TEXT NOT NULL; normalized title key. |
| `artist_id` | TEXT NOT NULL; FK to `artists.artist_id`, ON DELETE RESTRICT; represents the album artist. |

`UNIQUE(normalized_name, artist_id)` defines local album identity. `albums_artist_id` indexes the FK. Display title and artist spelling are retained from the first matching insert.

### `songs`

| Column | Definition |
|---|---|
| `song_id` | TEXT PRIMARY KEY NOT NULL; UUIDv4 exposed as frontend `id`. |
| `name` | TEXT NOT NULL; parsed title/fallback, exposed as `title`. |
| `artist_id` | TEXT NOT NULL; FK to credited artist, ON DELETE RESTRICT. |
| `album_id` | TEXT NOT NULL; FK to album, ON DELETE RESTRICT. |
| `file_hash` | TEXT NOT NULL UNIQUE; lowercase full-file SHA-256 hex; CHECK length = 64. |
| `filename` | TEXT NOT NULL; original import filename, not a source path. |
| `audio` | BLOB NOT NULL; exact imported bytes; CHECK length > 0. |
| `duration` | REAL NOT NULL; seconds; CHECK >= 0. |
| `disc_number` | Nullable INTEGER. |
| `track_number` | Nullable INTEGER. |
| `artwork` | Nullable BLOB containing extracted embedded picture bytes. |
| `artwork_mime` | Nullable TEXT; paired with artwork. |

A CHECK requires artwork and MIME to be both null or both nonnull. `songs_artist_id` and `songs_album_id` index the foreign keys. Primary/unique constraints also create their SQLite lookup indexes. The schema does not currently require positive disc/track numbers, nonempty names, UUID syntax, or hexadecimal hash characters beyond hash length; production insertion supplies generated IDs and calculated hashes.

### Identity examples

| Import | Result |
|---|---|
| Same bytes, same or renamed filename | Existing SongID, duplicate count incremented. |
| Same title, different live/studio recording | Separate SongID when bytes differ. |
| Same recording re-encoded at another bitrate | Separate SongID. |
| Same MP3 with edited tags/artwork | Separate SongID because complete bytes changed. |
| Same album title, different album artist | Different AlbumIDs. |
| Same title/album artist, different named edition such as Deluxe | Different AlbumIDs when normalized titles differ. |

No acoustic equivalence, external recording ID, ISRC lookup, edition reconciliation, or user-driven merge exists. Do not describe hash deduplication as audio fingerprinting.

### Migrations and connection guarantees

`LibraryStore` holds `Mutex<Option<Connection>>`. Both IPC commands execute on blocking workers and serialize through `access`. Initialization enables foreign keys before beginning an immediate transaction; `PRAGMA user_version` controls migrations:

- Version 0: execute `001_library.sql`, set version 1, commit.
- Version 1: accept the existing schema.
- Higher versions: return an error without downgrading or clearing data.

The code does not opt into WAL, a custom journal mode, encryption, or automatic repair. It does not run integrity checks or verify every expected schema object on every startup. An unreadable database is not replaced with an empty one. Errors opening/migrating the database reach the frontend; failure computing the app data path occurs earlier in Tauri setup.

For a future migration, add a new SQL file and version step; do not rewrite migration 1 to change an already-deployed schema. Keep schema changes and version increments transactional and add old-version upgrade tests.

## 6. Metadata and album organization

Lofty probes a `Cursor` over supplied bytes; it never opens a caller-provided path. It reads the primary tag, or first available tag, for title, artist, album, album artist, track number, and disc number. Audio properties supply duration.

Fallbacks are filename without the `.mp3` suffix for title, `Unknown artist` for credited artist, and `Local collection` for album. Metadata text is trimmed; whitespace-only values use fallbacks. Filename is still stored separately for ordering.

Embedded artwork selection searches all tags for a front cover, otherwise the first picture. PNG, JPEG, and GIF MIME types are accepted. An unsupported selected picture results in no cover; the code does not search again for a different supported picture. Sidecar JPG/PNG files are not loaded. The placeholder is `src/assets/unknown-cover.svg`.

Artist/album identity normalization performs NFKD decomposition, removes combining marks, lowercases, converts runs of nonletters/nonnumbers to spaces, and trims. Album display names additionally collapse whitespace. Album artist uses a nonblank album-artist tag first; otherwise it removes a trailing `feat`, `feat.`, `ft`, `ft.`, or `featuring` credit from the credited artist. The full credited artist remains the song's artist.

Frontend grouping prefers persisted `albumId`; a normalized title/album-artist key remains as a fallback for inputs without database IDs, including tests. Each album object is `{ id, title, artist, tracks, cover }`.

Album display order uses `Intl.Collator` with numeric comparison and base sensitivity: title, then artist. Locale is the runtime default. Track order is disc (missing/falsy treated as 1), track (missing/falsy last), natural filename (fallback ID), then ID as a tie-breaker. Album artwork is the first available cover in sorted track order, otherwise the placeholder; Now Playing prefers that album cover over individual track artwork.

Compilation tracks with different song artists group together when their album-artist tags match. Untagged tracks from one artist group into that artist's Local collection. Matching album tags cannot distinguish two distinct releases with the same title and album artist unless an edition is reflected in the tags.

## 7. Native commands and frontend contracts

Only two application commands are exposed. Both take no database path, SQL, or source filesystem path.

### `load_library`

```js
const songs = await invoke('load_library');
// SavedSong[]; includes full audio and embedded-cover bytes.
```

### `import_song`

```js
const result = await invoke('import_song', {
  filename: file.name,
  bytes: Array.from(new Uint8Array(await file.arrayBuffer())),
});
// { status: 'imported' | 'duplicate', track: SavedSong }
```

The frontend filters `.mp3` case-insensitively. Native validation checks probed content rather than trusting extension/MIME. Neither command exposes general file-reading or shell capabilities.

### Transfer shapes

Rust uses serde camelCase for SavedSong and flattened Track fields:

```ts
type SavedSong = {
  id: string;
  artistId: string;
  albumId: string;
  filename: string;
  bytes: number[];
  title: string;
  artist: string;
  album: string;
  albumArtist: string | null; // Joined saved records currently supply the album artist.
  trackNumber: number | null;
  discNumber: number | null;
  duration: number; // seconds
  cover: { mime: string; bytes: number[] } | null;
};

type LibraryError = {
  kind: 'invalid' | 'database';
  message: string;
};
```

These are documentation shapes; the frontend uses JavaScript, not TypeScript. A worker-join failure is surfaced as `database`. Native `song_by_id` is an internal helper, not a public IPC command. There is no general search/query/update/delete command yet.

The frontend adapter exposes `load()`, `importFiles(files)`, and `dispose()`. Load/import return `{ albums, skipped, duplicates, error }`. Load rejects on startup failure. Import catches invalid files, stops on other native errors, and returns a partial successful snapshot plus an error string. Hydrated tracks replace transfer `bytes` with an audio `src` Blob URL and transfer cover bytes with a cover URL/null.

The track Map provides ID lookup and deduplication in memory. Preserving existing track object references is important: `usePlayback` depends on track object identity and would reload media if those objects were recreated during every regrouping.

## 8. Playback and navigation

App stores `{ position, albumIndex, trackIndex, revision }`. `position` is an unbounded carousel position wrapped for selection. `albumIndex` and `trackIndex` identify the active/paused song. `revision` forces reloading when a deliberate selection lands on the same track object, such as wrapping a one-track library.

`advanceTrack` returns the next track within an album or moves to the adjacent album, wrapping both ways. A forward boundary selects track zero; a backward boundary selects the previous album's last track. It assumes a nonempty album list with nonempty tracks; controls prevent normal empty-library calls.

The playback hook creates one Audio element per mount. It listens for time updates, metadata/duration changes, endings, and errors. Selection changes reset elapsed time and seed duration from tags. The WebView may replace that duration with its own finite duration after media loads. Play rejection or a media error stops playing and shows “This audio file could not be played.” Files may therefore import successfully but fail playback on a particular system codec implementation.

Seeks require `readyState >= 1` and clamp to `[0, duration]`. Seek timers use refs to the latest playback callbacks to avoid stale selections. Blur, cancellation, pointer-capture loss, release, and unmount stop timers; canceled/held gestures suppress an accidental skip click.

Now Playing bounds nonfinite or negative progress, displays zero until duration is usable, and exposes `aria-valuenow`, `aria-valuemax`, and `aria-valuetext` as `m:ss of m:ss`. It displays no numeric timestamp text outside accessibility attributes. There is no drag-to-seek slider, volume control, shuffle, repeat mode selector, media-session integration, or playback history.

## 9. Screen animation, styling, and assets

### MENU screen morph

`WidgetSurface` receives `open`, a ref to the actual MENU button, a copy of its face, screen contents, and controls. The button geometry is measured relative to the 242 × 174 screen slot. A translated, clipped card begins as the MENU face, grows/flies into the screen slot, and reverses on close. The control bar stays in place.

Four Web Animations animate translation, clip path, face opacity, and shadow. Opening is 180 ms with `cubic-bezier(0, .05, .8, 1)`. Closing has a 70 ms delay plus 170 ms with `cubic-bezier(.15, 0, .55, 1)`. Card radius is 20 px with 4 px of clip bleed for shadows. MENU presses during an active run reverse the animations from their current positions. Phases are `closed`, `opening`, `open`, and `closing` on `data-screen`.

CSS stages content with short opacity/blur/translation transitions; opening content delays include 100, 270, and 303 ms, so all content settling can outlast the 180 ms card flight. Completed held animations are canceled after resting styles take over. Missing Web Animations support or reduced-motion preference uses immediate phase changes; reduced-motion CSS also disables content, carousel, timeline, and Now Playing transitions/animation. Active animation cleanup on component unmount is not explicitly implemented.

The source comment references `marked.dev/ref/a593b290` for the tab motion. It is a design reference recorded in code, not a runtime dependency or a newly verified external source.

### Geometry and visuals

- Global font stack prefers SF Pro Text/system sans serif; page/root backgrounds are transparent and text selection is disabled.
- Widget padding is 12 px; screen is 242 × 174 px; the fixed gap below it is 12 px. Hiding the screen does not shrink or reposition the native window.
- Cover Flow uses 80 × 80 artwork, CSS perspective 400 px, cover reflections, and 320 ms transform transitions. The first neighbor shifts 48 px, later neighbors 29 px each; depth caps at -16 px and rotation at ±65 degrees. Rendering is not virtualized.
- Cards use 20 px corners and layered ring/drop shadows.
- MENU face is 34 × 24 px. Skip faces are approximately 34.779 × 24.953 px; the play face is approximately 24.748 × 25.844 px. SVG image bounds include shadows and intentionally exceed face bounds.
- Now Playing is a two-row CSS grid: metadata on the left, 74 × 74 artwork on the right, and a centered 171 × 13 progress track below. Title clamps to two lines; artist/album truncate.
- Progress fill uses blue/cyan stops `#00a2ef`, `#00a9f2`, `#29daf7`, half-opacity strokes, rounded ends, and inset shadow. Zero progress hides the fill border.
- Library status/error text is positioned within the small card. No responsive/resizable layout is implemented.

### Design provenance

The Figma references recorded by the project are:

- [Cover Flow, node 7:1480](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/Untitled?node-id=7-1480).
- [Now Playing, node 8:1823](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/Untitled?node-id=8-1823).
- [Playback controls, node 8:1783](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/Untitled?node-id=8-1783): rewind 8:1784, play 8:1787, fast forward 8:1790.
- [MENU bar, node 18:670](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/Untitled?node-id=18-670): CSS face 18:671 and vector MENU label 18:672.

Control SVGs include white faces, shadows, and `#AEB3B6` glyphs; avoid adding a second CSS face behind them. Pause has no exported design state and uses an inline glyph on a matching CSS face. No demo album covers or playable demo songs are included. The native test tone is not automatically imported.

## 10. Desktop configuration and security

| Setting | Current value |
|---|---|
| Product / package / library | `iPod` / `pocket-ipod` / `pocket_ipod_lib` |
| App identifier | `com.pocket-ipod.desktop` |
| Version | 0.1.0 in npm, Cargo, and Tauri config |
| Window | `main`, 266 × 256, centered, visible, focused, nonresizable |
| Decorations/shadow | Disabled; UI draws its own card shadows |
| Maximize/minimize | Both disabled in configuration |
| Transparency/topmost/workspaces | Enabled, including macOS private API feature |
| First mouse | `acceptFirstMouse: true` |
| Bundle targets | `all`; PNG, ICO, ICNS icons configured |
| macOS minimum | Configured 10.15; not evidence of a tested support matrix |
| Permissions | `core:window:allow-start-dragging` and custom `allow-library` on `main` |

Current CSP:

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self' ipc: http://ipc.localhost
```

There is no enabled filesystem asset protocol or filesystem/shell/opener plugin. Audio and covers use Blob URLs. Native SQL uses parameters for user-derived values. The fixed database path is derived natively; the frontend cannot choose arbitrary files to read through library commands.

The database is plaintext local application data and contains full audio copies. Encryption, retention controls, automatic backup, import size limits, signing/notarization, and production telemetry are not configured. macOS private APIs are enabled for the transparent desktop window; public distribution requirements need a separate review. No CI configuration or repository-level license file was found during this handoff inspection; do not assume either exists elsewhere.

## 11. Dependencies, setup, and builds

### Declared dependencies

| Layer | Package | Declared version/features |
|---|---|---|
| Frontend | React / React DOM | `^19.3.1` |
| Frontend/native bridge | `@tauri-apps/api` | `^2.13.0` |
| Desktop CLI | `@tauri-apps/cli` | `^2.13.1` |
| Build | Vite / React plugin | `^6.0.0` / `^4.7.0` |
| Tests | Vitest / jsdom | `^5.1.2` / `^26.1.0` |
| Tests | Testing Library React / user-event | `^16.3.3` / `^14.6.15` |
| Rust | Tauri / tauri-build | `2`; Tauri `macos-private-api` feature |
| Rust | serde | `1`, `derive` |
| Rust | Lofty | `0.26` |
| Rust | rusqlite | `0.38`, `bundled` |
| Rust | uuid | `1`, `v4` |
| Rust | sha2 | `0.10` |
| Rust | unicode-normalization / regex | `0.1` / `1` |

These are manifest ranges, not a substitute for the exact resolved versions in both lockfiles. Keep the lockfiles when transferring the project. There is no Python dependency for the app.

### Normal setup

README specifies Node.js 22.12+ and Rust 1.94+; Cargo also declares `rust-version = 1.94`. Native prerequisites depend on the target OS; macOS needs Xcode command-line tooling. The handoff checks used Node v22.20.0 and Rust 1.100.1 on the local Apple Silicon environment, not the minimum versions.

From the project root:

```sh
npm ci
npm run dev
```

`npm run start` is an alias for `tauri dev`. Tauri starts Vite through its `beforeDevCommand`. Vite binds `127.0.0.1:1420` with strict port selection; the watcher ignores `src-tauri/**`. Only `VITE_` and `TAURI_ENV_*` prefixes are exposed as frontend environment variables.

`npm run dev:frontend` starts only Vite. It is useful for layout work, but a normal browser does not provide Tauri IPC or native window dragging, so it is not a standalone functional player without mocks.

### Commands

| Command | Result |
|---|---|
| `npm test` | Run all frontend tests once. |
| `npm run build` | Build frontend into `dist/`; does not compile the desktop shell. |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib` | Native tests in debug/test profile. |
| `cargo test --release --manifest-path src-tauri/Cargo.toml --lib` | Native tests with release optimization. |
| `cargo check --manifest-path src-tauri/Cargo.toml --lib` | Native compile/type check. |
| `cargo fmt --manifest-path src-tauri/Cargo.toml --check` | Check Rust formatting without rewriting. |
| `npm run tauri -- build --debug --no-bundle` | Build the desktop debug executable with embedded frontend. |
| `npm run build:desktop` | Build release desktop bundles for the host platform. |

Tauri calls `npm run build` before desktop builds. A production build embeds the frontend and needs neither a browser tab nor a localhost server. Expected macOS release app path is `src-tauri/target/release/bundle/macos/iPod.app`; the verified earlier debug executable path was `src-tauri/target/debug/pocket-ipod`.

Vite emits assets separately (`assetsInlineLimit: 0`) and targets `chrome105` on Windows or `safari13` otherwise. Build targets alone do not prove runtime support for every API used, notably Web Animations and `inert`; animation has a fallback but older WebView behavior still needs testing.

### Toolchain discovered in this workspace

Cargo was not initially on PATH, but an existing temporary toolchain was found:

```sh
CARGO_HOME=/private/tmp/ipod-cargo \
RUSTUP_HOME=/private/tmp/ipod-rustup \
/private/tmp/ipod-cargo/bin/cargo test --offline --manifest-path src-tauri/Cargo.toml --lib
```

For Tauri CLI builds in this particular environment, also prepend `/private/tmp/ipod-cargo/bin` to PATH. These temporary directories are not project assets or portable prerequisites. Prefer installing/configuring a normal Rust toolchain on another machine. Offline commands require already-cached dependencies; the initial dependency fetch required network access.

## 12. Testing and verification

### Verified at this handoff

| Check | Result |
|---|---|
| `npm test` | 34 tests passed across 5 files. |
| Native `cargo test --offline ... --lib` with the discovered toolchain | 9 tests passed. |
| `npm run build` | Passed; Vite v6.4.6 reported in output. |
| Desktop debug build | Passed during the SQLite implementation earlier in this conversation; not rerun for the later MENU/animation changes in this handoff. |
| Interactive desktop relaunch/playback smoke test | Not performed. |
| Windows/Linux, minimum macOS/runtime versions | Not verified. |
| Clippy | Attempted earlier; unavailable because the temporary toolchain lacks that component. |

Counts changed from earlier reports because screen/control tests were revised after the SQLite work. Prefer the fresh results above to previous chat totals.

### Frontend coverage

| Test file | Cases |
|---|---|
| `App.test.jsx` | 13: startup hydration/playback, import loading gate, startup errors, preservation across inserted albums, grouping/selection, album browsing, quick skips, natural endings, hold seeking, pause/resume, drag behavior, empty-library controls, MENU independence. |
| `WidgetSurface.test.jsx` | 4: initially closed/inert, MENU toggle, other events do not open it, tab flight/reversal. |
| `NowPlaying.test.jsx` | 3: artwork/details, moving accessible progress, zero/unknown and full duration. |
| `albums.test.js` | 6: normalized grouping, artist/edition separation, natural ordering, art sharing, persisted AlbumID grouping, cross-album advancement. |
| `library.test.js` | 8: saved-byte hydration/disposal, stable objects on append, duplicate handling, invalid files, partial batch database failures, startup failure propagation, disposal during load/import. |

Vitest uses jsdom and `src/test-setup.js`. Audio `play`, `pause`, and `load` are mocked; PointerEvent maps to MouseEvent; pointer capture is mocked. Tests clean React mounts and mock calls after each case. Animation tests simulate the Web Animations interface. These tests verify application logic, not real codec output, native file picker behavior, OS window movement, or visual fidelity.

### Native coverage

The nine tests cover corrupt MP3 rejection; repeatable migration/newer-version rejection; stable IDs for exact duplicates and new IDs for tag variants; compilation/normalized album grouping and edition separation; real ID3 metadata and embedded artwork; PK/hash/FK constraints; failed-import rollback; byte/ID/artwork persistence across database reopen; and preservation of unreadable database files.

`src-tauri/tests/fixtures/tone.mp3` is a generated 150 ms, 440 Hz mono tone at 22,050 Hz and 32 kbps. Tests add metadata/artwork in memory and use temporary databases with UUID-based paths. No copyrighted recording or FFmpeg install is needed to run them. The fixture README records its FFmpeg regeneration command. Some album/constraint tests insert controlled metadata directly; another test exercises actual tagged MP3 parsing through import.

### Remaining manual acceptance checklist

1. Launch the latest desktop build; verify controls appear with the screen closed and MENU alone opens/closes the card.
2. Import a small set including an album, a compilation, a distinct edition, a corrupt MP3, and a duplicate under a different filename.
3. Confirm album grouping, natural track order, artwork, duplicate count, and invalid-file count.
4. Play, pause/resume, browse, cross album boundaries, seek both directions, and test the final-to-first wrap.
5. Add an alphabetically earlier album while playing; confirm the same song and elapsed time remain active.
6. Close/reopen MENU during playback; rapidly reverse its animation; test reduced motion and keyboard focus.
7. Quit, move the original imported test files, relaunch, and verify saved songs still play with the same SongIDs.
8. Test dragging, transparency, topmost/workspace behavior, and quitting on the actual target OS.
9. Test database errors/newer schemas only against an isolated test data directory or backed-up test database; verify no automatic reset occurs.

## 13. Operations, troubleshooting, and data care

### Database inspection and backup

There is no backup/export UI. To take a simple file backup, quit the app first and copy `library.sqlite3` to a safe location; do not delete or replace the source. If copying while the app is running, use SQLite's backup mechanism rather than assuming a single live-file copy is consistent. Preserve any journal/WAL files if a future version changes journaling. Restoring should likewise be done with the app closed and a compatible schema version.

Optional read-only diagnostics, when the sqlite CLI is installed:

```sh
sqlite3 -readonly "$HOME/Library/Application Support/com.pocket-ipod.desktop/library.sqlite3" \
  'PRAGMA user_version; PRAGMA integrity_check; PRAGMA foreign_key_check;'
sqlite3 -readonly "$HOME/Library/Application Support/com.pocket-ipod.desktop/library.sqlite3" \
  'SELECT song_id, name, artist_id, album_id, filename FROM songs;'
```

These commands describe manual diagnostics; they are not run automatically by the app. Avoid dumping audio BLOBs just to inspect the library. There is no supported destructive reset command, removal UI, automatic repair, or database downgrade path.

### Troubleshooting

| Symptom | Likely checks |
|---|---|
| Only controls visible | Press MENU; this is the intended initial state. Hover does not reveal the screen. |
| No songs yet | Import MP3s; old Music folder contents are not automatically loaded. |
| Browser-only startup fails | Use `npm run dev` for Tauri IPC; Vite alone lacks the native runtime. |
| Library unavailable | Read the alert; inspect app data directory permissions, free disk space, database validity/version, and competing locks. Relaunch after correcting the cause. Do not silently recreate the database. |
| Duplicate count after renaming | Expected: deduplication uses bytes, not filename. |
| Another SongID after retagging | Expected: tags are part of the hashed file. |
| Album split unexpectedly | Check album-artist tags, credited artist fallback, and named edition text. |
| Distinct releases grouped together | Current identity is normalized album title + album artist; no release catalog ID exists. |
| Missing artwork | Only supported embedded artwork is read; adjacent image files are ignored. |
| Import succeeds, playback fails | Test the MP3 in the target system WebView; metadata parsing is not codec playback validation. |
| Large startup/import memory use | All audio is hydrated and copied through JSON-style numeric arrays; no lazy retrieval or limits exist. |
| Dev server fails to start | Free `127.0.0.1:1420`; strict port behavior intentionally does not choose another port. |
| `cargo` missing here | Configure the standard Rust PATH or use the discovered temporary toolchain if still present. |
| macOS Tauri build reports `FSEventStreamStart returned false` | This occurred under the execution sandbox; the same build succeeded with permitted execution outside it. It was not a source compile error. |

### Observability

There is no telemetry, structured log backend, or built-in diagnostics screen. Tests/builds print to the terminal. Library errors reach UI alerts; playback uses a generic error message. Tauri setup/run failures can surface as process startup failures. Preserve exact command output when handing off a new failure.

## 14. Known limitations and next work

### Existing limitations

- Full audio and artwork are loaded on startup, serialized as numeric arrays, and copied into Blob objects. This is suitable as a foundation for small libraries, not a proven large-library design.
- The frontend array view is backed by a session Map; no browser storage is used. Every new mount hydrates again.
- No import size limit, cancellation protocol, pagination, lazy audio loading, background indexing, file watcher, or cross-window/process refresh exists.
- Only MP3 import is supported. Older scanner support for WAV/M4A/FLAC/etc. no longer applies.
- Artist identity uses normalized names and album identity uses normalized title plus artist; ambiguous names/releases can merge. One artist credit per song is modeled.
- No metadata-editing, song deletion, merge, search, playlists, favorites, statistics, saved playback position, or export/recovery UI exists.
- No application encryption or user accounts. No automatic import of legacy folders or migration of earlier session memory.
- Current tests mock audio/animations; actual sound, native file selection, animation smoothness, and desktop relaunch behavior still need the manual check above.
- macOS minimum 10.15 is configuration, not a tested guarantee. Windows/Linux and older WebViews need validation.
- No explicit cancellation of active screen animations on unmount is implemented; investigate if the surface becomes dynamically mounted/unmounted.

### Documentation discrepancies identified

The short README still calls the UI “three playback controls” and does not yet describe MENU's four-button bar and screen morph. `src/assets/SOURCES.md` still mentions adjacent cover images, although only embedded artwork is now read. This handoff records the source-confirmed behavior; those notes should be reconciled in a later documentation edit. An older hover-driven screen implementation has been superseded by MENU-only control.

### Suggested next work, not an approved feature commitment

1. Run the actual desktop acceptance checklist and validate platform/WebView support.
2. Commit the complete intended working tree, including new native migrations/tests and UI assets, so another checkout can reproduce it.
3. For larger libraries, separate metadata loading from audio retrieval and add bounded native streaming or lazy fetch by SongID without weakening filesystem restrictions.
4. Add data export/backup and deliberate removal/editing operations with transactions and stable identities.
5. Extend identities/credits only when requirements justify release IDs, multiple artist credits, or acoustic matching; avoid inferring these from titles alone.
6. Add CI for frontend tests/builds and platform-native tests; define supported OS versions and distribution signing/notarization.

## 15. Working-tree handoff and change guidance

### Repository state at inspection

The latest commit was `cfece81` (`initial v1 with playback and local file storage`), preceded by `839db8c` (`Initial commit`). The current implementation is substantially ahead of that commit and was **not committed** during the prior work or this handoff.

Modified files included README, Cargo manifests/lockfile, capabilities/permissions, native entry/library code, Tauri config, App/tests, SkipButton, album grouping/tests, asset provenance and playback SVGs, library adapter, and stylesheet.

Untracked additions included the migration directory, `database.rs`, native fixture directory, WidgetSurface and its tests, MENU/rewind SVGs, and library adapter tests. This handoff itself is also a new file. Run `git status --short` to get the authoritative current list; files may have changed since this snapshot.

Do not commit only tracked modifications: omitting the untracked database module/migration or UI assets will break another checkout. Do not reset or overwrite the existing UI changes while working on persistence. Generated build/cache directories remain ignored.

### Important invariants for future changes

- SongID, file identity hash, album identity, and display title serve different purposes; keep them distinct.
- Keep artist/album references enforced by SQLite and enable foreign keys before transactions on every new connection.
- Make new imports/migrations atomic and preserve existing records on failure.
- Never clear the database on exit or silently replace a failed/newer database.
- Group persisted songs by AlbumID and preserve playing selection by SongID across sorting/imports.
- Preserve hydrated track objects and existing Blob URLs when adding songs, unless a deliberate media reload is intended.
- Dispose session resources and ignore stale asynchronous responses without deleting durable storage.
- Keep native database paths/SQL internal and align IPC registration, permission definitions, and frontend command names.
- MENU controls visibility; playback controls must not introduce implicit screen opening/closing.
- Keep SVG face/shadow dimensions in mind when changing button CSS; verify accessibility and reduced motion along with visuals.

To orient quickly, read App, the frontend library adapter, the native repository and migration, then playback/grouping and WidgetSurface. Run the listed checks before changing behavior, and update this handoff when the architecture or contracts change.

## Menu-bar uploads and content-height layout (December 2026)

- Right/two-finger click the iPod menu-bar icon for **Upload Tracks**, a separator, and **Quit iPod**. Left click still toggles the player. The empty-library upload prompt remains; Cover Flow and Now Playing have no persistent upload control or reserved toolbar row.
- `src-tauri/src/upload.rs` uses the native `tauri-plugin-dialog` MP3 picker. Selected paths stay native; background work reads/imports each file through the existing SQLite import rules. `tracks-upload` events carry started/progress/finished metadata, skipped/duplicate counts and errors. Cancellation finishes without changing the library. The final event replays metadata idempotently. No filesystem or dialog commands are exposed to the webview.
- The frontend registers its event listener before enabling the menu through `set_upload_ready`. The native atomic busy guard prevents repeat pickers; startup and active imports disable the menu. Listener cleanup disables it. `createLibrary().applyNativeBatch` preserves existing track objects and album redirects; `applyLibrary` preserves playing and browsed selections.
- `.card` hugs the view plus playback controls with symmetric vertical padding, and is centred inside the fixed LCD. Artwork scale and outer iPod dimensions stay fixed. Conditional feedback uses compact, symmetric spacing to fit the screen; there is no empty feedback row.
- Tests cover native file validation/duplicate handling, picker availability, native event application/replay, cancellation, listener cleanup and uninterrupted playback. Rebuild the native app for the tray menu/plugin changes to take effect.
