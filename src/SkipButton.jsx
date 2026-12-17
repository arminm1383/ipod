import { useEffect, useRef } from 'react';
import forwardIcon from './assets/fast-forward.svg';
import rewindIcon from './assets/rewind.svg';

export const HOLD_MS = 450; // a press held this long seeks instead of skipping
export const SEEK_EVERY_MS = 250; // while held, it seeks again this often
export const HOLD_SEEK = 5; // seconds each of those seeks moves

// Rewind and fast-forward (Figma 72:747 and 72:727). A quick press skips; held while a song plays, the
// button seeks through it instead, and letting go does not also skip.
export default function SkipButton({ direction, playing, onSkip, onSeek }) {
  const timers = useRef({ held: false });
  const latest = useRef();
  latest.current = { playing, onSeek, onSkip };
  const stop = () => {
    clearTimeout(timers.current.delay);
    clearInterval(timers.current.repeat);
    timers.current.delay = timers.current.repeat = undefined;
  };
  useEffect(() => {
    // Leaving the app mid-hold (Cmd-Tab, a notification) may never deliver the release.
    const cancel = () => { stop(); timers.current.held = true; };
    window.addEventListener('blur', cancel);
    return () => { stop(); window.removeEventListener('blur', cancel); };
  }, []);

  return <button type="button" className={direction < 0 ? 'skip-button rewind' : 'skip-button'}
    aria-label={direction > 0 ? 'Fast forward' : 'Rewind'}
    onPointerDown={event => {
      if (event.button !== 0) return;
      stop();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      timers.current.held = false;
      if (!playing) return;
      timers.current.delay = setTimeout(() => {
        timers.current.held = true;
        const seek = () => { if (latest.current.playing) latest.current.onSeek(direction * HOLD_SEEK); };
        seek();
        timers.current.repeat = setInterval(seek, SEEK_EVERY_MS);
      }, HOLD_MS);
    }}
    onPointerUp={stop}
    onPointerCancel={() => { stop(); timers.current.held = true; }}
    onLostPointerCapture={stop}
    onClick={() => {
      if (!timers.current.held) latest.current.onSkip(direction);
      timers.current.held = false;
    }}>
    <img src={direction < 0 ? rewindIcon : forwardIcon} width="19.2" height="10.4" alt="" draggable="false" />
  </button>;
}
