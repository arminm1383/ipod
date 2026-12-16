import { useCallback, useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import playIcon from './assets/play.svg';
import { advanceTrack } from './albums.js';
import SkipButton from './SkipButton.jsx';
import { loadLibrary } from './library.js';
import { usePlayback } from './usePlayback.js';
import NowPlaying from './NowPlaying.jsx';

const wrap = (value, count) => count ? ((value % count) + count) % count : 0;

export default function App() {
  const [library, setLibrary] = useState({ albums: [], folder: '', skipped: 0 });
  const [loading, setLoading] = useState(true);
  const [libraryError, setLibraryError] = useState('');
  const [navigation, setNavigation] = useState({ position: 0, albumIndex: 0, trackIndex: 0, revision: 0 });
  const { albums } = library;
  const { position, albumIndex, trackIndex, revision } = navigation;
  const selected = wrap(position, albums.length);
  const album = albums[selected];
  const track = albums[albumIndex]?.tracks[trackIndex];
  const advance = useCallback(direction => setNavigation(value => {
    const { albumStep, ...selection } = advanceTrack(albums, value.albumIndex, value.trackIndex, direction);
    return { ...value, ...selection, position: value.position + albumStep, revision: value.revision + 1 };
  }), [albums]);
  const onEnded = useCallback(() => advance(1), [advance]);
  const { playing, elapsed, duration, error, seekBy, toggle } = usePlayback(track, revision, onEnded);

  function skip(direction) {
    if (playing) advance(direction);
    else setNavigation(value => ({ ...value, position: value.position + direction }));
  }

  function playPause() {
    if (!playing && selected !== albumIndex) {
      setNavigation(value => ({ ...value, albumIndex: selected, trackIndex: 0, revision: value.revision + 1 }));
    }
    toggle();
  }

  useEffect(() => {
    let active = true;
    loadLibrary().then(result => {
      if (active) { setLibrary(result); setLoading(false); }
    }).catch(reason => {
      if (active) { setLibraryError(String(reason)); setLoading(false); }
    });
    return () => { active = false; };
  }, []);

  function moveWindow(event) {
    if (event.button === 0 && !event.target.closest('[data-interactive]')) {
      void getCurrentWindow().startDragging();
    }
  }

  return <main className="widget" onPointerDown={moveWindow} aria-label="iPod">
    {playing && track ? <NowPlaying track={track} albumCover={albums[albumIndex].cover} elapsed={elapsed} duration={duration} /> : <section className="cover-card" aria-label="Music collection">
      {!album ? <div className="library-empty">
        <p>{loading ? 'Loading your music…' : libraryError ? 'Music folder unavailable' : 'No songs yet'}</p>
        {!loading && <small>{libraryError || 'Choose File → Open Music Folder, add songs, then reopen iPod.'}</small>}
        {!loading && library.skipped > 0 && <small>{library.skipped} unreadable audio file(s) skipped.</small>}
        {library.folder && <code>{library.folder}</code>}
      </div> : <><div className="cover-display" role="group" aria-label="Album covers">
        <div className="covers">
          {albums.map((item, index) => {
            const offset = wrap(index - position + albums.length / 2, albums.length) - albums.length / 2;
            const distance = Math.abs(offset);
            const x = Math.sign(offset) * (Math.min(distance, 1) * 48 + Math.max(0, distance - 1) * 29);
            return <div className="cover" key={item.id} data-selected={index === selected}
              style={{
                transform: `translateX(${x}px) translateZ(${-Math.min(distance, 1) * 16}px) rotateY(${-Math.sign(offset) * Math.min(distance, 1) * 65}deg)`,
                zIndex: Math.round((albums.length - distance) * 10),
                opacity: albums.length < 3 ? 1 : Math.min(1, (albums.length / 2 - distance) * 2),
              }}>
              <img src={item.cover} alt={`${item.title} — ${item.artist}`} draggable="false" />
            </div>;
          })}
        </div>
      </div>
      <p className="album-title" aria-live="polite">{album.title}</p>
      {error && <p className="playback-error" role="alert">{error}</p>}</>}
    </section>}
    <div className="playback-controls" role="group" aria-label="Playback controls">
      <SkipButton direction={-1} disabled={!album} playing={playing} onSkip={skip} onSeek={seekBy} />
      <button type="button" disabled={!album} data-interactive aria-label={playing ? 'Pause' : 'Play'} aria-pressed={playing} onClick={playPause}>
        {playing ? <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="3" y="2" width="3" height="10" rx="1" /><rect x="8" y="2" width="3" height="10" rx="1" /></svg> : <img src={playIcon} alt="" draggable="false" />}
      </button>
      <SkipButton direction={1} disabled={!album} playing={playing} onSkip={skip} onSeek={seekBy} />
    </div>
  </main>;
}
