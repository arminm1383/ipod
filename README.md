# iPod

A React + Tauri desktop music widget with a persistent local music folder, a display-only Cover Flow carousel, and three playback controls.

## Add your music

1. Launch iPod and choose **File → Open Music Folder** (`Cmd+Shift+O` on macOS).
2. Copy your audio files into that folder. Artist/album subfolders are supported.
3. Quit and reopen iPod. The carousel now contains albums built from those files.

On macOS the folder is:

```text
~/Library/Application Support/com.pocket-ipod.desktop/Music
```

The folder lives outside the app bundle, so its contents survive app rebuilds and updates. On Windows/Linux, Tauri uses the platform's application-local-data directory with the same app identifier and a `Music` subfolder.

Each **album** becomes one carousel entry. Album title and album artist are matched after normalizing capitalization, whitespace, punctuation, and accents. The album artist tag keeps compilation songs together even when the individual songs credit different artists. If absent, the song artist is used, with a trailing featuring credit removed. Different artists and named editions (such as Deluxe) remain distinct.

Albums are ordered alphabetically. Their songs are ordered by disc number, then track number; missing track numbers fall back to natural filename order (`2` before `10`). The first available cover represents the album and is shared with songs that lack their own art.

The native scan reads title, artist, album, album artist, disc/track numbers, duration, and embedded artwork directly from audio tags. Untagged songs use their filename, `Unknown artist`, and `Local collection`; unknown albums group by artist.

Artwork uses an embedded front cover first, then `<song filename>.jpg`/`.png` beside the song, then `cover.jpg`/`cover.png` in its folder. A local placeholder appears when artwork is absent. Extracted covers are cached in the app's adjacent `Artwork` folder.

The scan recognizes MP3, M4A, AAC, WAV, FLAC, AIFF, OGG, and Opus. Playback codec support follows the system WebView. Unsupported/corrupt audio metadata is skipped during scanning; a playback error is shown if the WebView cannot decode a file. Non-audio files and symbolic links are ignored.

Album grouping is derived from the existing tag scan, so this remains the **local filesystem layer only**. There is no SQLite database, JSON index, cloud service, file watcher, or background sync. Folder additions/removals appear on the next launch. The former demo songs, sample covers, and generated tones have been removed.

## Use the player

- In the carousel, fast forward/rewind browse albums; covers animate to the center.
- Play selects the centered album and starts its first song in Now Playing.
- During playback, a quick fast-forward press skips to the next song in that album. After its last song, playback continues into the next album. Natural song endings follow the same order; the final album wraps to the first.
- Hold fast forward for 450 ms to seek ahead five seconds, repeated every 250 ms until released. Releasing a hold does not skip a song. Holding rewind seeks backwards by the same amount; a quick rewind selects the previous song, including across album boundaries.
- Pause returns to the album carousel. Play resumes the paused song if the same album remains selected. Selecting a different album starts it from its first song.
- Now Playing shows song details on the left, the album cover on the right, and a live blue-to-cyan progress bar below. The bar follows playback time and holding either seek button; elapsed/total time is exposed to accessibility tools.
- Drag the display or space around the controls to move the widget. Covers cannot be selected or scrolled directly.
- Quit through the application menu or Dock/taskbar.

The compact layouts follow the [Cover Flow mockup](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/Untitled?node-id=7-1480) and [Now Playing reference](https://www.figma.com/design/JNEB2UysF4SUnYw4Wuu0nX/Untitled?node-id=8-1823).

## Development

Install Node.js 22.12+, Rust 1.94+, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). macOS requires Xcode command line tools.

```sh
npm install
npm run dev
```

This launches the native floating window; Vite is used internally for development.

```sh
npm test
cargo test --release --manifest-path src-tauri/Cargo.toml --lib
npm run build:desktop
```

The built app embeds the frontend and needs no browser or localhost server. On macOS, open `src-tauri/target/release/bundle/macos/iPod.app`. `npm run build` builds frontend assets only.

Native tests create temporary WAV files to check metadata extraction, nested folders, filename fallback, artwork extraction/caching, file removal, and symlink exclusion. JavaScript tests cover album normalization/grouping, disc/track ordering, album selection, cross-album playback, repeated hold seeking, pause/resume, and window dragging. Native tests also verify album-artist and disc/track metadata extraction.

## Native implementation

`src-tauri/src/library.rs` scans the local folder using Lofty for audio metadata. The `load_library` command takes no user-supplied path and runs its scan off the UI thread. The native File menu opens only the managed music folder. It grants no general filesystem/shell access to the frontend.

Tauri's asset protocol serves audio and artwork from the `Music` and `Artwork` directories only. The frontend receives paths/metadata and streams the audio directly; it does not copy entire songs through IPC or hold them in JavaScript memory.

The configured window remains transparent, frameless, always on top, and 266 × 256 logical pixels. macOS transparency uses Tauri's private API feature for direct distribution. Public distribution signing is not configured.
