import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import uploadIcon from './assets/upload.svg';
import menuLabel from './assets/menu-label.svg';
import playPauseIcon from './assets/play-pause.svg';
import { advanceTrack } from './albums.js';
import Bezel from './Bezel.jsx';
import CoverFlow from './CoverFlow.jsx';
import SkipButton from './SkipButton.jsx';
import { createLibrary } from './library.js';
import { beginImport, observeStartup } from './loadTest.js';
import { usePlayback } from './usePlayback.js';
import NowPlaying from './NowPlaying.jsx';

const wrap = (value, count) => count ? ((value % count) + count) % count : 0;
// Loading indicator after the Marked reference "A running command label that shimmers": three dots that
// darken in a wave, left to right. Decorative; the label beside it carries the words.
const LoadingDots = () => <span className="loading-dots" aria-hidden="true"><span /><span /><span /></span>;

export default function App() {
  const [library, setLibrary] = useState({ albums: [], skipped: 0 });
  const [loading, setLoading] = useState(true);
  const [initialized, setInitialized] = useState(false);
  const storage = useRef(null);
  const importing = useRef(false);
  const [menuReady, setMenuReady] = useState(false);
  const nativeUpload = useRef(null);
  const [libraryError, setLibraryError] = useState('');
  const [navigation, setNavigation] = useState({ position: 0, albumIndex: 0, trackIndex: 0, revision: 0 });
  // Which view the card shows. Picking or playing an album opens Now Playing; MENU and the Left Arrow go
  // back to the covers.
  const [nowPlayingShown, setNowPlayingShown] = useState(false);
  const { albums } = library;
  const { position, albumIndex, trackIndex, revision } = navigation;
  const selected = wrap(position, albums.length);
  const album = albums[selected];
  const startupFailed = !initialized && !loading;
  const track = albums[albumIndex]?.tracks[trackIndex];
  const currentSelection = useRef(null);
  currentSelection.current = { trackId: track?.id, selectedId: album?.id };
  const advance = useCallback(direction => setNavigation(value => {
    const { albumStep, ...selection } = advanceTrack(albums, value.albumIndex, value.trackIndex, direction);
    return { ...value, ...selection, position: value.position + albumStep, revision: value.revision + 1 };
  }), [albums]);
  const onEnded = useCallback(() => advance(1), [advance]);
  const { playing, elapsed, duration, error, seekTo, seekBy, toggle } = usePlayback(track, revision, onEnded);
  const showingNowPlaying = nowPlayingShown && Boolean(track);

  // Scrolling and dragging the Cover Flow browse albums, a step at a time.
  const browse = steps => setNavigation(value => ({ ...value, position: value.position + steps }));

  // The playback controls at the bottom of the card stay live in every state, never disabled; with no songs
  // they have nothing to act on.
  // MENU goes home: back to the covers, centred on the playing album. Playback carries on.
  const goHome = () => setNowPlayingShown(false);

  // Rewind and fast-forward change songs in Now Playing (playing or paused) and browse albums on the covers.
  function skip(direction) {
    if (!album) return;
    if (showingNowPlaying) advance(direction);
    else browse(direction);
  }

  // On the covers, Play plays the centred album from its first song whenever it is not the album already
  // loaded, even while another album plays. Otherwise it is play/pause, and pausing only pauses: the card
  // stays where it is. Starting or resuming from the covers turns the card to Now Playing.
  const startsSelected = Boolean(album) && !showingNowPlaying && selected !== albumIndex;
  const showsPause = playing && !startsSelected;
  function pressPlay() {
    if (!album) return;
    if (startsSelected) {
      setNavigation(value => ({ ...value, albumIndex: selected, trackIndex: 0, revision: value.revision + 1 }));
      setNowPlayingShown(true);
      if (!playing) toggle();
      return;
    }
    if (!playing) setNowPlayingShown(true);
    toggle();
  }

  // A brief press on a cover centres it and plays that album from its first song, even while another
  // album plays, and the card turns to Now Playing.
  function pick(index) {
    setNavigation(value => ({
      ...value,
      position: value.position + wrap(index - value.position + albums.length / 2, albums.length) - albums.length / 2,
      albumIndex: index,
      trackIndex: 0,
      revision: value.revision + 1,
    }));
    setNowPlayingShown(true);
    if (!playing) toggle();
  }

  // Space pauses and resumes the song, in either view. Before anything has played (nothing has been
  // picked or advanced yet) it plays the centred album, as a press on its cover would.
  function playPause() {
    if (!album) return;
    if (revision === 0) pick(selected);
    else toggle();
  }

  // Keys work while the dropdown has focus (it takes focus when the menu-bar icon opens it, or when
  // clicked). Space plays or pauses; the Left Arrow goes back from Now Playing to the covers. A key
  // the focused playback bar has used to seek is left alone.
  const keys = useRef(null);
  keys.current = { playPause, showingNowPlaying, album };
  useEffect(() => {
    const press = event => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const { playPause, showingNowPlaying, album } = keys.current;
      if (event.key === ' ' && album) {
        // Also keeps Space from activating whatever is focused, such as the upload picker.
        event.preventDefault();
        if (!event.repeat) playPause();
      } else if (event.key === 'ArrowLeft' && showingNowPlaying) {
        event.preventDefault();
        setNowPlayingShown(false);
      }
    };
    const release = event => {
      if (event.key === ' ' && keys.current.album) event.preventDefault();
    };
    window.addEventListener('keydown', press);
    window.addEventListener('keyup', release);
    return () => {
      window.removeEventListener('keydown', press);
      window.removeEventListener('keyup', release);
    };
  }, []);

  useEffect(() => {
    const startupAt = performance.now();
    const session = createLibrary();
    storage.current = session;
    session.load().then(result => {
      if (storage.current !== session) return;
      setLibrary(result);
      setInitialized(true);
      void observeStartup(result, performance.now() - startupAt).catch(error => console.error('Load-test startup failed', error));
    }).catch(reason => {
      if (storage.current === session) setLibraryError(reason?.message || String(reason));
    }).finally(() => {
      if (storage.current === session) setLoading(false);
    });
    return () => { storage.current = null; session.dispose(); };
  }, []);

  function applyLibrary(result) {
    const { trackId, selectedId } = currentSelection.current;
    const nextAlbum = result.albums.findIndex(item => item.tracks.some(song => song.id === trackId));
    const nextSelected = result.albums.findIndex(item => item.id === (result.albumRedirects?.[selectedId] || selectedId));
    if (nextAlbum >= 0) setNavigation(value => ({
      ...value,
      position: nextSelected >= 0 ? nextSelected : nextAlbum,
      albumIndex: nextAlbum,
      trackIndex: result.albums[nextAlbum].tracks.findIndex(song => song.id === trackId),
    }));
    setLibrary(result);
    setLibraryError(result.error || '');
  }

  nativeUpload.current = payload => {
    const session = storage.current;
    if (!session) return;
    if (payload.kind === 'started') {
      importing.current = true;
      setLoading(true);
      setLibraryError('');
    } else {
      applyLibrary(session.applyNativeBatch(payload));
      if (payload.kind === 'finished') {
        importing.current = false;
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    let active = true;
    let unlisten;
    listen('tracks-upload', event => { if (active) nativeUpload.current(event.payload); }).then(stop => {
      if (!active) { stop(); return; }
      unlisten = stop;
      setMenuReady(true);
    }).catch(reason => {
      if (active) setLibraryError(`Upload menu unavailable: ${reason?.message || String(reason)}`);
    });
    return () => {
      active = false;
      unlisten?.();
      void invoke('set_upload_ready', { ready: false }).catch(() => {});
    };
  }, []);

  useEffect(() => {
    void invoke('set_upload_ready', { ready: initialized && !loading && menuReady })
      .catch(reason => setLibraryError(`Upload menu unavailable: ${reason?.message || String(reason)}`));
  }, [initialized, loading, menuReady]);

  async function importMusic(event) {
    const selectionReceived = performance.now();
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length || importing.current || !initialized || loading) return;
    const trace = beginImport(files, selectionReceived);
    if (trace?.rejected) {
      setLibraryError(trace.rejected);
      void trace.finish(undefined, trace.rejected).catch(error => console.error('Load-test rejection export failed', error));
      return;
    }
    let importedResult;
    let importError = '';
    importing.current = true;
    setLoading(true);
    setLibraryError('');
    const session = storage.current;
    try {
      const result = await session.importFiles(files, trace, progress => {
        if (storage.current === session) { applyLibrary(progress); trace?.published(); }
      });
      importedResult = result;
      if (storage.current === session) {
        applyLibrary(result);
      }
    } catch (reason) {
      importError = reason?.message || String(reason);
      if (storage.current === session) setLibraryError(reason?.message || String(reason));
    } finally {
      importing.current = false;
      if (storage.current === session) setLoading(false);
      if (trace) void trace.finish(importedResult, importError).catch(error => console.error('Load-test export failed', error));
    }
  }

  // The screen hugs the view and playback controls with equal vertical padding. Messages add
  // a row only when there is feedback; native Upload Tracks lives in the tray icon's context menu.
  return <main className="widget" aria-label="iPod" aria-busy={loading}>
    <Bezel><div className="card">
      {(libraryError || error || library.skipped > 0 || library.duplicates > 0 || (album && loading)) && <div className="card-messages">
        {libraryError && <p className="library-error" role="alert" title={libraryError}>{libraryError}</p>}
        {error && <p className="playback-error" role="alert" title={error}>{error}</p>}
        {album && loading && <small className="import-progress" role="status">Uploading Tracks<LoadingDots /></small>}
        {(library.skipped > 0 || library.duplicates > 0) && <small className="import-status" role="status">
          {library.skipped > 0 && `${library.skipped} file(s) skipped. `}
          {library.duplicates > 0 && `${library.duplicates} already in library.`}
        </small>}
      </div>}
      {showingNowPlaying ? <NowPlaying track={track} albumCover={albums[albumIndex].cover} elapsed={elapsed} duration={duration} onSeek={seekTo} /> : <section className="card-view" aria-label="Music collection">
        {!album ? startupFailed ? <div className="library-empty">
          <p>Library unavailable</p>
          <small>Your saved library has been kept intact.</small>
        </div> : <label className="upload-tracks" data-busy={loading}>
          {loading ? <LoadingDots /> : <img src={uploadIcon} width="46.625" height="59.025" alt="" draggable="false" />}
          <span className="upload-label">{!initialized ? 'Loading Tracks' : loading ? 'Uploading Tracks' : 'Click to Upload Tracks'}</span>
          <input type="file" accept=".mp3,audio/mpeg" multiple disabled={loading || !initialized} onChange={importMusic} />
        </label> : <CoverFlow albums={albums} position={position} onBrowse={browse} onPick={pick} />}
      </section>}
      <div className="playback-controls" role="group" aria-label="Playback controls">
        <span className="menu-slot">
          <button type="button" className="menu-button" aria-label="Menu" onClick={goHome}>
            <span className="menu-glyph"><img src={menuLabel} width="28.6" height="12" alt="" draggable="false" /></span>
          </button>
        </span>
        <SkipButton direction={-1} playing={playing && showingNowPlaying} onSkip={skip} onSeek={seekBy} />
        <button type="button" className="play-button" aria-label={showsPause ? 'Pause' : 'Play'} aria-pressed={showsPause} onClick={pressPlay}>
          <span className="glyph-frame"><img src={playPauseIcon} width="14.2024" height="8.11096" alt="" draggable="false" /></span>
        </button>
        <SkipButton direction={1} playing={playing && showingNowPlaying} onSkip={skip} onSeek={seekBy} />
      </div>
    </div></Bezel>
  </main>;
}
