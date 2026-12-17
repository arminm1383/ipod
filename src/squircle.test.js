import { describe, expect, it } from 'vitest';
import { IOS_SMOOTHING, squirclePath } from './squircle.js';

// The points a path's commands end at, in absolute coordinates (the path uses M, L, c, a and Z only).
function vertices(path) {
  const points = [];
  let x = 0, y = 0;
  for (const [, command, args] of path.matchAll(/([MLcaZ])([^MLcaZ]*)/g)) {
    const v = args.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (command === 'M' || command === 'L') [x, y] = v;
    else if (command === 'c') { x += v[4]; y += v[5]; }
    else if (command === 'a') { x += v[5]; y += v[6]; }
    if (command !== 'Z') points.push([command, x, y]);
  }
  return points;
}
const close = (a, b) => expect(Math.abs(a - b)).toBeLessThan(1e-3);

describe('squirclePath', () => {
  it('is a plain rounded rectangle without smoothing', () => {
    const path = squirclePath(240, 174, 8, 0);
    expect(path.startsWith('M232 0 ')).toBe(true);
    expect(path).toContain('a8 8 0 0 1 8 8');
    expect(path).toContain('L0 8 ');
  });

  it('uses iOS smoothing (60%) by default, easing each corner in over 1.6 x its radius', () => {
    expect(IOS_SMOOTHING).toBe(.6);
    const path = squirclePath(240, 174, 8);
    expect(path).toBe(squirclePath(240, 174, 8, .6));
    expect(path.startsWith('M227.2 0 ')).toBe(true);
    const points = vertices(path);
    expect(points.find(([command]) => command === 'L').slice(1)).toEqual([240, 174 - 12.8]);
    // The top-left corner ends 12.8px along the top side, and the path closes along it to where it began.
    const [, endX, endY] = points.at(-1);
    close(endX, 12.8); // (each relative step is rounded to 4 decimals, so this is within 0.001)
    close(endY, 0);
    expect(path.endsWith('Z')).toBe(true);
  });

  it("keeps each corner's arc on the circle an unsmoothed corner would have", () => {
    const [w, r] = [240, 8];
    const [, arcStart, arcEnd] = vertices(squirclePath(w, 174, r)); // after the move: curve, arc, curve
    for (const [, x, y] of [arcStart, arcEnd]) close(Math.hypot(x - (w - r), y - r), r);
    // The arc is centred on the corner's diagonal: 90 x (1 - 0.6) = 36 degrees of it, 18 each side of 45.
    close(Math.atan2(arcEnd[2] - r, arcEnd[1] - (w - r)) - Math.atan2(arcStart[2] - r, arcStart[1] - (w - r)), 36 * Math.PI / 180);
  });

  it('stays symmetric: every side is inset by the same amount at both ends', () => {
    const points = vertices(squirclePath(238, 172, 7));
    const xs = points.map(([, x]) => +x.toFixed(4) + 0), ys = points.map(([, , y]) => +y.toFixed(4) + 0);
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(238);
    expect(Math.min(...ys)).toBe(0);
    expect(Math.max(...ys)).toBe(172);
    const sides = points.filter(([command]) => command === 'L' || command === 'M');
    expect(sides.map(([, x, y]) => [+x.toFixed(4), +y.toFixed(4)])).toEqual([[238 - 11.2, 0], [238, 172 - 11.2], [11.2, 172], [0, 11.2]]);
  });

  it('keeps corners from overlapping on a small shape', () => {
    // At most half the shorter side, with the smoothing reduced to fit.
    const path = squirclePath(100, 40, 50);
    expect(path.startsWith('M80 0 ')).toBe(true);
    expect(path).toContain('a20 20 0 0 1 20 20');
  });

  it('is a plain rectangle without a radius', () => {
    expect(squirclePath(10, 6, 0)).toBe('M0 0H10V6H0Z');
  });
});
