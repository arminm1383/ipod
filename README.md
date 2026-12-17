# iPod

A React + Tauri macOS menu-bar music widget with a persistent SQLite MP3 library. Click its menu-bar icon and a Cover Flow card drops down; scroll or drag to browse albums, and press a cover to play it.

For the complete architecture, data contracts, operations, and current handoff status, see [HANDOFF.md](HANDOFF.md).

## Getting started

You need macOS with three tools installed:

1. **Xcode Command Line Tools**: run `xcode-select --install`
2. **Node.js 22.12 or newer**: download it from [nodejs.org](https://nodejs.org)
3. **Rust 1.94 or newer**:
   ```sh
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   ```
   Then open a new terminal window.

In the project folder, run:

```sh
npm install
npm run dev
```

The first launch compiles the app and takes a few minutes; later launches are much faster. iPod starts as an icon in the menu bar, with no window and no Dock icon. Click the icon to drop the card down, then click **Click to Upload Tracks** to import music. To stop, right-click the icon and choose **Quit iPod**, or press `Ctrl+C` in the terminal.

If `npm run dev` says `cargo metadata … No such file or directory`, Rust isn't on your PATH yet: open a new terminal (or run `source "$HOME/.cargo/env"`) and try again.

Not on macOS? Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system, then run the same two commands.

## Add your music

Launch iPod, click its menu-bar icon, and click **Click to Upload Tracks** to select one or more local MP3 files; the label shows **Uploading Tracks…** while they import. To add tracks from any state, right-click (or two-finger click) the menu-bar icon and choose **Upload Tracks**, beside **Quit iPod**. A native MP3 picker opens even while the player is hidden. Import progress appears only while uploading; playback continues. Songs are stored in the app’s SQLite database and become available progressively during import. Saved songs load automatically on subsequent launches.

Original files stay untouched and are no longer needed after import. Quitting releases playback memory while keeping all saved audio and artwork. Startup reads only indexed metadata; audio and artwork are fetched from SQLite when needed. No MP3 folder is extracted.

The database is `library.sqlite3` in Tauri’s application-local-data directory. On macOS: `~/Library/Application Support/com.pocket-ipod.desktop/library.sqlite3`. Older `Music`/`Artwork` folders are left untouched; select those MP3s explicitly to import them.

Every song has a stable UUID SongID, name, Artist foreign key, and Album foreign key. A separate SHA-256 hash deduplicates byte-for-byte identical files, even after renaming. Different encodings, tag edits, live recordings, and album releases remain distinct tracks; matching titles do not imply identical recordings. Duplicate imports are counted separately from invalid files.

MP3 tags supply title, artist, album artist, album, disc/track numbers, duration, and embedded artwork. Missing tags fall back to the filename, `Unknown artist`, and `Local collection`. Missing artwork uses a local placeholder. Invalid files and non-MP3s are skipped and counted. Playback codec support follows the system WebView.

Albums have stable IDs and are grouped by AlbumID. Import resolves albums using normalized title and album artist (falling back to artist with trailing featuring credits removed), and the carousel sorts alphabetically. Songs sort by disc number, track number, then natural filename order. The first available embedded cover represents the album. Sidecar artwork is no longer read.

## Use the player

- Click the iPod icon in the menu bar to drop the card down under it, and click the icon again to put it away. Nothing else hides it: it stays open over other apps and on every desktop until you click the icon.
- Right-click the icon for **Quit iPod**. ⌘Q also quits while the card is focused.
- Scroll over the covers, with a trackpad or mouse wheel in either direction, to step through albums.
- Or press, hold and drag across the covers: they follow the pointer and settle on the nearest album when you let go.
- A quick press on a cover, like pressing a button, plays that album from its first song and turns the card to Now Playing. A longer still press does nothing. Playback continues through the album and into the next one; the last album wraps to the first.
- Now Playing shows the album cover on the left, turned in perspective with a reflection, the song details on the right, and a live blue-to-cyan progress bar below.
- The buttons along the bottom of the card work on both the covers and Now Playing:
  - **MENU** goes home to the covers, centred on the playing album. The song keeps playing.
  - **Play/Pause**: on the covers, it plays the centred album from its first song whenever that isn't the album already loaded, even while another one plays. Otherwise it pauses and resumes, and pausing leaves the card where it is. Starting or resuming from the covers turns the card to Now Playing.
  - **Rewind** and **fast-forward**: a quick press changes song in Now Playing (playing or paused) and steps through albums on the covers. Hold one while a song plays in Now Playing to seek 5 seconds at a time; letting go doesn't also skip.
  - With no songs yet the buttons stay on screen and live, with nothing to act on.
- Scrub by pressing or dragging along the progress bar: the bar follows the pointer, and the song moves there when you let go. The bar is also a slider for keyboard and accessibility tools: Tab to it, then use the arrow keys (5 seconds), Home or End.
- Keys work while the card has focus, which it takes when the menu-bar icon opens it or when you click it:
  - **Space** pauses and resumes the song, in Now Playing or on the covers. Before anything has played, it plays the centred album.
  - **←** (Left Arrow) goes back from Now Playing to the covers, centred on the playing album. The song keeps playing.

Every state uses a 264px-wide, content-height card based on the Figma [Cover Flow card](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/iPod-Widget?node-id=60-664) and [Now Playing card](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/iPod-Widget?node-id=60-548). The card hugs the current view and playback controls with equal 16px top/bottom padding, 8px side padding and a 12px gap. The whole stack is vertically centred in the screen. There is no reserved upload toolbar in Cover Flow or Now Playing. Feedback occupies space only when present, with tighter equal padding and gaps to keep it inside the screen.

The playback controls (19.2px) are grey pills for MENU, rewind, play/pause (the iPod's ▶II) and fast-forward, 6.4px apart.

The card is the screen of a silver iPod classic (`src/Bezel.jsx`), 264 × 198. The face is built in CSS from measurements of photographs of the real thing:

- **Body:** the anodised aluminium face, a neutral silver with a fine generated grain (an SVG noise filter, not an image).
- **Edge:** a bevelled edge that rolls off to a faint polished-steel lip.
- **Window:** a thin dark mask around the white screen.

The card is scaled evenly into the 238 × 172 screen. The light follows the pointer and comes to rest above and to the left. The sheen on the face, the shading of its edges, the reflections in the steel and the glare on the glass all move with it. Reduce Motion keeps the light still.

## Development

`npm run dev` (see [Getting started](#getting-started)) launches the native floating window and reloads it as you edit; Vite is used internally to serve the interface into it.

To run the tests and build a standalone app:

```sh
npm test
cargo test --release --manifest-path src-tauri/Cargo.toml --lib
npm run build:desktop
```

The built app embeds the frontend and needs no browser or localhost server. On macOS, open `src-tauri/target/release/bundle/macos/iPod.app`. `npm run build` builds frontend assets only.

JavaScript tests cover startup hydration, imports, duplicate/error handling, cleanup, album IDs and ordering, playback preservation, the Cover Flow gestures (scroll, hold-and-drag, brief press), the Space and Left Arrow keys, scrubbing, the MENU, play/pause, rewind and fast-forward buttons (including hold-to-seek), and the iPod face's moving light (following the pointer, resting, Reduce Motion). Native tests also cover where the card drops down under the menu-bar icon. Native tests use a generated MP3 fixture to verify migrations, database constraints, transactional rollback, duplicate/variant identity, and persistence across database reopen.

## Native implementation

`src-tauri/src/database.rs` owns the SQLite repository, using bundled SQLite through rusqlite. Schema migration 1 creates artists, albums, and songs, with enforced foreign keys and uniqueness constraints. Migration 2 adds a covering metadata index. Migration 3 repairs evidence-backed guest-credit album splits and stores original album-artist evidence plus redirects; song IDs, audio and credited artists stay intact. `PRAGMA user_version` tracks transactional migrations; newer or unreadable databases produce a visible error and are never automatically replaced. One connection is serialized across blocking workers.

`import_song` accepts raw binary MP3 bytes with a percent-encoded `x-ipod-filename` header, validates tags with Lofty, and atomically saves the song, audio BLOB, embedded artwork, and artist/album relationships. Its reply and `load_library` contain metadata only, never audio/artwork byte arrays. Both commands accept no database or filesystem path. Invalid files are skipped; a database failure stops the batch, reports the error, and retains prior successful imports.

`src/library.js` builds the current metadata view and stable `ipod:` URLs. The native asynchronous media protocol serves audio/artwork by validated SongID from read-only SQLite connections, supports HEAD and byte ranges for seeking, and accepts no filesystem paths. Audio uses metadata preloading. Unmounting clears only session state and playback resources. Artist identity currently follows normalized tag names, and each song has one credited artist; external catalog matching, acoustic fingerprinting, and multi-artist credits are outside this foundation.

Imports use binary IPC to avoid numeric-array JSON encoding. The first saved track is published immediately, then updates are throttled to about 100 ms during a batch. Existing track objects and playing selections are preserved. See [performance measurements and limitations](PERFORMANCE.md).

The menu-bar icon and its Quit menu live in `src-tauri/src/tray.rs`. The window starts hidden; a click on the icon centres it under the icon, right at the bottom of the menu bar and kept on screen, and shows it, and the next click hides it. It is transparent, frameless, always on top, and 288 × 216 logical pixels: the 264 × 198 iPod with 6px above it and 12px at the sides and below for its shadows. It belongs to an accessory app, with no Dock icon or menu bar, and joins every desktop (Space) as a full-screen auxiliary window. So it opens over any app, including one in full screen (`src-tauri/src/overlay.rs`). The window is turned into a non-activating panel, as Spotlight's is. It takes clicks and the keyboard without bringing iPod forward, so the app you are in keeps its Space and stays in front. macOS transparency uses Tauri's private API feature for direct distribution. Public distribution signing is not configured.

## Initial import load testing

See [the load-test guide](scripts/load-test/README.md) for the isolated release build, generated 1/10/50/100-song corpus, desktop run procedure, stage timings, memory sampling, correctness checks, and reports. Start with `npm run load-test:fixtures`, `npm run load-test:build`, then `npm run load-test:run`. Results and test databases stay in ignored `perf/`; production data is not reset.

## Album matching

Guest credits no longer split an established album when its primary artist is supported by the other tracks. Explicit album-artist tags, ambiguous matches, band names such as AC/DC, and named editions are protected. Existing duplicates are repaired transactionally on the updated app’s next launch. See [album matching and repair](ALBUM_MATCHING.md) for the rules and verified cases.
