import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Bezel, { REST_LIGHT } from './Bezel.jsx';

// Animation frames run only when a test flushes them, so each test controls how far the light has eased.
let frames;
beforeEach(() => {
  frames = new Map();
  let next = 1;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.set(next, callback); return next++; });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => frames.delete(id));
});
afterEach(() => { vi.restoreAllMocks(); delete window.matchMedia; });

function settle() {
  act(() => {
    for (let i = 0; i < 500 && frames.size; i++) {
      const [[id, callback]] = frames;
      frames.delete(id);
      callback(performance.now());
    }
  });
}

// The body is laid out at 264 x 198 from (12, 6), as in the menu-bar window.
function renderBezel(children = <p>screen</p>) {
  const view = render(<Bezel>{children}</Bezel>);
  const body = view.container.querySelector('.ipod');
  body.getBoundingClientRect = () => ({ left: 12, top: 6, width: 264, height: 198, right: 276, bottom: 204, x: 12, y: 6 });
  return { ...view, body };
}
const light = body => [Number(body.style.getPropertyValue('--light-x')), Number(body.style.getPropertyValue('--light-y'))];
const point = (x, y) => act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y })); });

describe('Bezel', () => {
  it('puts what it is given in the screen, inside the window in the face', () => {
    const { body, getByText } = renderBezel();
    const screen = body.querySelector('.ipod-window > .ipod-screen');
    expect(screen.contains(getByText('screen'))).toBe(true);
  });

  it('builds its finish from layers that assistive technology and the pointer pass over', () => {
    const { body } = renderBezel();
    for (const layer of ['.ipod-rim', '.ipod-face', '.ipod-glass']) expect(body.querySelector(layer).getAttribute('aria-hidden')).toBe('true');
    expect(body.querySelector('.ipod-screen').hasAttribute('aria-hidden')).toBe(false);
    // The grain is generated noise (an SVG turbulence filter), not a picture.
    expect(body.querySelector('.ipod-grain feTurbulence').getAttribute('type')).toBe('fractalNoise');
    expect(body.querySelectorAll('.ipod-rim img, .ipod-face img, .ipod-glass img')).toHaveLength(0);
  });

  it('gives each bezel its own grain filter', () => {
    const { container } = render(<><Bezel /><Bezel /></>);
    const ids = [...container.querySelectorAll('.ipod-grain filter')].map(filter => filter.id);
    expect(new Set(ids).size).toBe(2);
    container.querySelectorAll('.ipod-grain rect').forEach((rect, i) => expect(rect.getAttribute('filter')).toBe(`url(#${ids[i]})`));
  });

  it('starts with the light at rest, above and to the left', () => {
    const { body } = renderBezel();
    expect(light(body)).toEqual([REST_LIGHT.x, REST_LIGHT.y]);
  });

  it('eases the light toward the pointer, across the body from -1 to 1', () => {
    const { body } = renderBezel();
    point(12 + 264 * .75, 6 + 198 * .25); // three quarters across, a quarter down
    act(() => { const [[id, callback]] = frames; frames.delete(id); callback(0); });
    const [x1, y1] = light(body);
    expect(x1).toBeGreaterThan(REST_LIGHT.x); // on its way, not there yet
    expect(x1).toBeLessThan(.5);
    expect(y1).toBeGreaterThan(REST_LIGHT.y);
    settle();
    expect(light(body)).toEqual([.5, -.5]);
  });

  it('holds the light at the edge when the pointer is beyond the body', () => {
    const { body } = renderBezel();
    point(0, 400);
    settle();
    expect(light(body)).toEqual([-1, 1]);
  });

  it('returns the light to rest when the pointer leaves the window or the app loses focus', () => {
    const { body } = renderBezel();
    point(276, 204);
    settle();
    act(() => { document.dispatchEvent(new MouseEvent('pointerout', { relatedTarget: null })); });
    settle();
    expect(light(body)).toEqual([REST_LIGHT.x, REST_LIGHT.y]);

    point(276, 204);
    settle();
    act(() => { window.dispatchEvent(new Event('blur')); });
    settle();
    expect(light(body)).toEqual([REST_LIGHT.x, REST_LIGHT.y]);
  });

  it('keeps the light where it is when the pointer moves between elements inside the window', () => {
    const { body } = renderBezel();
    point(276, 204);
    settle();
    act(() => { body.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })); });
    settle();
    expect(light(body)).toEqual([1, 1]);
  });

  it('leaves the light at rest with Reduce Motion on', () => {
    window.matchMedia = query => ({ matches: query.includes('reduce'), media: query });
    const { body } = renderBezel();
    point(276, 204);
    settle();
    expect(light(body)).toEqual([REST_LIGHT.x, REST_LIGHT.y]);
  });

  it('stops following the pointer once removed', () => {
    const { body, unmount } = renderBezel();
    point(276, 204);
    unmount();
    expect(frames.size).toBe(0);
    point(12, 6);
    expect(frames.size).toBe(0);
    expect(light(body)).toEqual([REST_LIGHT.x, REST_LIGHT.y]);
  });
});
