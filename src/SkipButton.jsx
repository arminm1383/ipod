import { useEffect, useRef } from 'react';
import forwardIcon from './assets/fast-forward.svg';

export default function SkipButton({ direction, disabled, playing, onSkip, onSeek }) {
  const timers = useRef({ held: false });
  const latest = useRef();
  latest.current = { playing, onSeek, onSkip };
  const stop = () => {
    clearTimeout(timers.current.delay);
    clearInterval(timers.current.repeat);
    timers.current.delay = timers.current.repeat = undefined;
  };
  useEffect(() => {
    const cancel = () => { stop(); timers.current.held = true; };
    window.addEventListener('blur', cancel);
    return () => { stop(); window.removeEventListener('blur', cancel); };
  }, []);

  return <button type="button" disabled={disabled} data-interactive
    aria-label={direction > 0 ? 'Fast forward' : 'Rewind'}
    onPointerDown={event => {
      if (event.button !== 0) return;
      stop();
      event.currentTarget.setPointerCapture(event.pointerId);
      timers.current.held = false;
      if (!playing) return;
      timers.current.delay = setTimeout(() => {
        timers.current.held = true;
        const seek = () => { if (latest.current.playing) latest.current.onSeek(direction * 5); };
        seek();
        timers.current.repeat = setInterval(seek, 250);
      }, 450);
    }}
    onPointerUp={stop}
    onPointerCancel={() => { stop(); timers.current.held = true; }}
    onLostPointerCapture={stop}
    onClick={() => {
      if (!timers.current.held) latest.current.onSkip(direction);
      timers.current.held = false;
    }}>
    <img className={direction < 0 ? 'rewind-icon' : undefined} src={forwardIcon} alt="" draggable="false" />
  </button>;
}
