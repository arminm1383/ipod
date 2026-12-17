import { useRef, useState } from 'react';

const formatTime = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
export const KEY_SEEK = 5; // seconds an arrow key moves the focused playback bar

export default function NowPlaying({ track, albumCover, elapsed, duration, onSeek }) {
  const length = Number.isFinite(duration) && duration > 0 ? duration : 0;
  // While the bar is being scrubbed it shows where the pointer is; the song moves there on release.
  const [scrub, setScrub] = useState(null);
  const scrubbing = useRef(false);
  const shown = scrub ?? elapsed;
  const time = Math.min(length, Math.max(0, Number.isFinite(shown) ? shown : 0));
  const percentage = length ? time / length * 100 : 0;

  const pointAt = event => {
    const bar = event.currentTarget.getBoundingClientRect();
    return bar.width ? Math.min(1, Math.max(0, (event.clientX - bar.left) / bar.width)) * length : 0;
  };
  const stop = () => { scrubbing.current = false; setScrub(null); };

  function press(event) {
    if (event.button !== 0 || !length) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    scrubbing.current = true;
    setScrub(pointAt(event));
  }
  function move(event) {
    if (scrubbing.current) setScrub(pointAt(event));
  }
  function release(event) {
    if (!scrubbing.current) return;
    onSeek?.(pointAt(event));
    stop();
    // A mouse scrub leaves the keys as they were: the Left Arrow still goes back to the covers.
    event.currentTarget.blur();
  }
  // Focused from the keyboard, the bar is a standard slider.
  function key(event) {
    if (!length) return;
    const target = { ArrowLeft: time - KEY_SEEK, ArrowDown: time - KEY_SEEK, ArrowRight: time + KEY_SEEK, ArrowUp: time + KEY_SEEK, Home: 0, End: length }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    onSeek?.(Math.min(length, Math.max(0, target)));
  }

  return <section className="card-view now-playing" aria-label="Now Playing">
    <div className="now-playing-content">
      <div className="selected-track" aria-live="polite">
        <h1 title={track.title}>{track.title}</h1>
        <p title={track.artist}>{track.artist}</p>
        <p title={track.album}>{track.album}</p>
      </div>
      <div className="selected-artwork">
        <img src={albumCover || track.cover} alt={`${track.album} album cover`} draggable="false" />
      </div>
    </div>
    <div className="playback-progress" role="slider" tabIndex={0} aria-label="Song position"
      aria-valuemin={0} aria-valuemax={length || 1} aria-valuenow={time}
      aria-valuetext={`${formatTime(time)} of ${formatTime(length)}`} data-scrubbing={scrub !== null}
      onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={stop}
      onLostPointerCapture={() => { if (scrubbing.current) stop(); }} onKeyDown={key}>
      <div className="playback-progress-fill" data-empty={percentage === 0} style={{ width: `${percentage}%` }} />
    </div>
  </section>;
}
