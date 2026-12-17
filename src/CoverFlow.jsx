import { useEffect, useRef, useState } from 'react';

// The Cover Flow is driven by gestures alone:
// - scrolling (trackpad or mouse wheel, either axis) steps through albums,
// - pressing, holding and dragging pulls the covers along under the pointer, settling on the nearest
//   one on release,
// - and a brief press on a cover, like a button press, picks that album.
export const WHEEL_STEP = 40; // px of scrolling per album once a scroll is under way
export const WHEEL_IDLE_MS = 250; // a pause this long starts a new scroll, whose first movement steps at once
export const DRAG_STEP = 40; // px of dragging per album
export const DRAG_SLOP = 4; // px a press may wander before it becomes a drag
export const PRESS_MS = 450; // a press held longer than this is a hold, not a pick

const wrap = (value, count) => count ? ((value % count) + count) % count : 0;
const LINE = 16;
const PAGE = 92;

export default function CoverFlow({ albums, position, onBrowse, onPick }) {
  const [shift, setShift] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gesture = useRef(null);
  const wheel = useRef({ sum: 0, direction: 0, at: -Infinity });
  const count = albums.length;
  const live = position - shift;
  const selected = wrap(Math.round(live), count);

  function settle(clientX) {
    const current = gesture.current;
    gesture.current = null;
    setDragging(false);
    setShift(0);
    if (!current?.dragging) return current;
    const steps = Math.round(-(clientX - current.x) / DRAG_STEP);
    if (steps) onBrowse(steps);
    return current;
  }
  const latest = useRef();
  latest.current = settle;
  useEffect(() => {
    // Leaving the app mid-drag (Cmd-Tab, a notification) may never deliver the release.
    const cancel = () => {
      const current = gesture.current;
      if (current) latest.current(current.x + current.dx);
    };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);

  function scroll(event) {
    if (gesture.current?.dragging) return;
    const scale = event.deltaMode === 1 ? LINE : event.deltaMode === 2 ? PAGE : 1;
    const delta = (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * scale;
    if (!delta) return;
    const state = wheel.current;
    const now = Date.now();
    const fresh = now - state.at > WHEEL_IDLE_MS || Math.sign(delta) !== state.direction;
    state.at = now;
    state.direction = Math.sign(delta);
    state.sum = fresh ? state.direction * WHEEL_STEP : state.sum + delta;
    const steps = Math.trunc(state.sum / WHEEL_STEP);
    if (steps) {
      state.sum -= steps * WHEEL_STEP;
      onBrowse(steps);
    }
  }

  function press(event) {
    if (event.button !== 0) return;
    const cover = event.target.closest?.('.cover');
    gesture.current = {
      id: event.pointerId, x: event.clientX, dx: 0, at: Date.now(), dragging: false,
      index: cover ? Number(cover.dataset.index) : -1,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function move(event) {
    const current = gesture.current;
    if (!current || event.pointerId !== current.id) return;
    current.dx = event.clientX - current.x;
    if (!current.dragging && Math.abs(current.dx) <= DRAG_SLOP) return;
    if (!current.dragging) { current.dragging = true; setDragging(true); }
    setShift(current.dx / DRAG_STEP);
  }

  function release(event) {
    const current = gesture.current;
    if (!current || event.pointerId !== current.id) return;
    settle(event.clientX);
    if (!current.dragging && current.index >= 0 && Date.now() - current.at < PRESS_MS) onPick(current.index);
  }

  function cancel(event) {
    const current = gesture.current;
    if (current && event.pointerId === current.id) settle(current.x + current.dx);
  }

  return <div className="cover-flow">
    <div className="cover-display" role="group" aria-label="Album covers" data-dragging={dragging}
      onWheel={scroll} onPointerDown={press} onPointerMove={move} onPointerUp={release}
      onPointerCancel={cancel} onLostPointerCapture={cancel}>
      <div className="covers">
        {albums.map((item, index) => {
          const offset = wrap(index - live + count / 2, count) - count / 2;
          const distance = Math.abs(offset);
          const x = Math.sign(offset) * (Math.min(distance, 1) * 48 + Math.max(0, distance - 1) * 29);
          return <div className="cover" key={item.id} data-index={index} data-selected={index === selected}
            style={{
              transform: `translateX(${x}px) translateZ(${-Math.min(distance, 1) * 16}px) rotateY(${-Math.sign(offset) * Math.min(distance, 1) * 65}deg)`,
              zIndex: Math.round((count - distance) * 10),
              opacity: count < 3 ? 1 : Math.min(1, (count / 2 - distance) * 2),
            }}>
            <img src={item.cover} alt={`${item.title} — ${item.artist}`} draggable="false" />
          </div>;
        })}
      </div>
    </div>
    <p className="album-title" aria-live="polite">{albums[selected].title}</p>
  </div>;
}
