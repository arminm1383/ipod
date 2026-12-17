// A rounded rectangle with Figma's corner smoothing ("iOS" is 60%), as an SVG path. Each corner keeps a
// circular arc of the given radius at its middle, centred where an unsmoothed corner's circle would be,
// shortened as the smoothing grows. Bézier curves join the arc to the sides, reaching (1 + smoothing) x
// radius along them, so the curvature eases in instead of starting abruptly as a circle's does. This is
// Figma's published construction ("Desperately seeking squircles", 2018), as the figma-squircle package
// draws it. Like that package it keeps corners from overlapping: the radius is at most half the shorter
// side, and the smoothing is reduced to fit.
const rad = degrees => degrees * Math.PI / 180;
const n = value => +value.toFixed(4);

export const IOS_SMOOTHING = .6;

function corner(radius, smoothing, budget) {
  smoothing = Math.max(0, Math.min(smoothing, budget / radius - 1));
  const p = Math.min((1 + smoothing) * radius, budget); // how far along each side the corner reaches
  const arcMeasure = 90 * (1 - smoothing);
  const arc = Math.sin(rad(arcMeasure / 2)) * radius * Math.SQRT2; // the arc's extent along each axis
  const alpha = (90 - arcMeasure) / 2;
  const beta = 45 * smoothing;
  const c = radius * Math.tan(rad(alpha / 2)) * Math.cos(rad(beta));
  const d = c * Math.tan(rad(beta));
  const b = (p - arc - c - d) / 3;
  return { a: 2 * b, b, c, d, p, arc };
}

export function squirclePath(width, height, radius, smoothing = IOS_SMOOTHING) {
  const budget = Math.min(width, height) / 2;
  const r = Math.min(radius, budget);
  if (!(r > 0)) return `M0 0H${n(width)}V${n(height)}H0Z`;
  const { a, b, c, d, p, arc } = corner(r, smoothing, budget);
  const ab = a + b, abc = a + b + c, bc = b + c;
  return [
    `M${n(width - p)} 0`, // top side, then clockwise from the top-right corner
    `c${n(a)} 0 ${n(ab)} 0 ${n(abc)} ${n(d)}`, `a${n(r)} ${n(r)} 0 0 1 ${n(arc)} ${n(arc)}`, `c${n(d)} ${n(c)} ${n(d)} ${n(bc)} ${n(d)} ${n(abc)}`,
    `L${n(width)} ${n(height - p)}`,
    `c0 ${n(a)} 0 ${n(ab)} ${n(-d)} ${n(abc)}`, `a${n(r)} ${n(r)} 0 0 1 ${n(-arc)} ${n(arc)}`, `c${n(-c)} ${n(d)} ${n(-bc)} ${n(d)} ${n(-abc)} ${n(d)}`,
    `L${n(p)} ${n(height)}`,
    `c${n(-a)} 0 ${n(-ab)} 0 ${n(-abc)} ${n(-d)}`, `a${n(r)} ${n(r)} 0 0 1 ${n(-arc)} ${n(-arc)}`, `c${n(-d)} ${n(-c)} ${n(-d)} ${n(-bc)} ${n(-d)} ${n(-abc)}`,
    `L0 ${n(p)}`,
    `c0 ${n(-a)} 0 ${n(-ab)} ${n(d)} ${n(-abc)}`, `a${n(r)} ${n(r)} 0 0 1 ${n(arc)} ${n(-arc)}`, `c${n(c)} ${n(-d)} ${n(bc)} ${n(-d)} ${n(abc)} ${n(-d)}`,
    'Z',
  ].join(' ');
}
