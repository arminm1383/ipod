import { useEffect, useId, useRef } from 'react';

// Where the light rests when the pointer is away: a studio key light above and a little to the left,
// as in Apple's product shots of the iPod classic. Positions run from -1 to 1 across the body.
export const REST_LIGHT = { x: -0.3, y: -0.7 };
const EASE = 0.16; // share of the remaining distance the light travels each frame
const SETTLED = 0.0005;

const clamp = value => Math.max(-1, Math.min(1, value));

// The light follows the pointer, as if the iPod were tilted under a lamp: the sheen on the aluminium,
// the reflections in the steel rim and the glare on the screen's glass move with it. It eases there
// frame by frame, and back to rest when the pointer leaves. With Reduce Motion on, it stays at rest.
function useLight(body) {
  useEffect(() => {
    const node = body.current;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const current = { ...REST_LIGHT };
    let target = { ...REST_LIGHT };
    let frame = 0;
    const show = () => {
      node.style.setProperty('--light-x', current.x.toFixed(4));
      node.style.setProperty('--light-y', current.y.toFixed(4));
    };
    const step = () => {
      frame = 0;
      current.x += (target.x - current.x) * EASE;
      current.y += (target.y - current.y) * EASE;
      if (Math.abs(target.x - current.x) < SETTLED && Math.abs(target.y - current.y) < SETTLED) Object.assign(current, target);
      else frame = requestAnimationFrame(step);
      show();
    };
    const aim = (x, y) => {
      target = { x, y };
      if (!frame) frame = requestAnimationFrame(step);
    };
    const follow = event => {
      if (reduce?.matches) return;
      const box = node.getBoundingClientRect();
      if (!box.width || !box.height) return;
      aim(clamp((event.clientX - box.left) / box.width * 2 - 1), clamp((event.clientY - box.top) / box.height * 2 - 1));
    };
    const rest = () => aim(REST_LIGHT.x, REST_LIGHT.y);
    const leave = event => { if (!event.relatedTarget) rest(); };
    show();
    window.addEventListener('pointermove', follow, { passive: true });
    document.addEventListener('pointerout', leave);
    window.addEventListener('blur', rest);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', follow);
      document.removeEventListener('pointerout', leave);
      window.removeEventListener('blur', rest);
    };
  }, [body]);
}

// A silver iPod classic's face around its screen, built from CSS and an SVG noise filter (no images):
// the polished steel lip of the back, the bead-blasted anodised aluminium face with its bevelled edge,
// and the black-masked glass window. The screen inside the window holds the widget. The window and the
// screen use CSS rounded corners so clipping always follows their actual layout size.
export default function Bezel({ children }) {
  const body = useRef(null);
  const grain = `ipod-grain-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  useLight(body);
  return <div className="ipod" ref={body}>
    <div className="ipod-rim" aria-hidden="true"><div className="ipod-rim-reflection" /></div>
    <div className="ipod-face" aria-hidden="true">
      <svg className="ipod-grain" width="100%" height="100%">
        <filter id={grain} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="1.4" numOctaves="2" seed="11" stitchTiles="stitch" />
          <feColorMatrix values="0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0.33 0.33 0.33 0 0  0 0 0 0 1" />
        </filter>
        <rect width="100%" height="100%" filter={`url(#${grain})`} />
      </svg>
      <svg className="ipod-patina" width="100%" height="100%">
        <filter id={`${grain}-patina`} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency=".19 .27" numOctaves="3" seed="23" stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
          <feComponentTransfer>
            <feFuncR type="linear" slope="2.8" intercept="-.85" />
            <feFuncG type="linear" slope="2.8" intercept="-.85" />
            <feFuncB type="linear" slope="2.8" intercept="-.85" />
          </feComponentTransfer>
        </filter>
        <rect width="100%" height="100%" filter={`url(#${grain}-patina)`} />
      </svg>
      <svg className="ipod-wear" viewBox="0 0 264 198" width="100%" height="100%" preserveAspectRatio="none">
        {/* Sparse paired light/dark hairlines, strongest at handled edges; no texture images. */}
        <g className="ipod-scuffs">
          <path d="M7 26l3-7m-4 19 1-5m5-19 6-5m5-3 9-1M46 5l13 .4m32-.8 7 .3M225 5l10 1m7 2 6 3m5 6 3 8m2 11-.4 9M5 64l.4 7m-.3 39 .5 12m.2 18-.3 6M258 72l-.4 13m.6 32-.5 6m.2 25-1 10M7 169l2 9m4 7 6 4m7 3 11 .6M63 193l11-.4m38 .7 8-.2m80-.1 12-.6m24-1 8-3m7-6 4-8" />
          <path d="M10 27l2-3m6-12 5-2m-8 29 2-5M46 9l5-.2M249 24l-2-5m7 42-.2 7M9 92l1 5m-1 64 2 4m8 17 4 2m18 4 6-.5M251 158l-2 6m-7 18-4 2m-16 4-8 .4" />
        </g>
        <g className="ipod-handling-marks">
          {/* Fixed, irregular positions avoid repeating tiles and animated/random wear. */}
          {Array.from({ length: 56 }, (_, i) => {
            const along = (i * 43.7 + 17) % 240;
            const depth = 2 + (i * 1.73) % 5;
            const length = 2 + (i * 3.13) % 12;
            const drift = ((i * 2.41) % 5) - 2.5;
            const side = i % 4;
            const x = side === 1 ? 264 - depth : side === 3 ? depth : 12 + along;
            const y = side === 0 ? depth : side === 2 ? 198 - depth : 14 + along * 170 / 240;
            const dx = side % 2 ? drift : -length;
            const dy = side % 2 ? length : drift;
            return <path key={i} d={`M${x} ${y}l${dx} ${dy}`} />;
          })}
        </g>
        <g className="ipod-scratches">
          <path d="M4 46l5-9M3 151l7-5M15 188l9-4M70 192l13-2M250 179l7-8M253 53l7-12M226 5l10 2M119 5l17 .6" />
          <path d="M4 46.5l5-9M3 151.5l7-5M15 188.5l9-4M70 192.5l13-2M250 179.5l7-8M253 53.5l7-12M226 5.5l10 2M119 5.5l17 .6" />
        </g>
      </svg>
      <div className="ipod-sheen" />
      <div className="ipod-bevel" />
    </div>
    <div className="ipod-window">
      <div className="ipod-screen">{children}</div>
      <div className="ipod-glass" aria-hidden="true">
        <div className="ipod-glare" />
      </div>
    </div>
  </div>;
}
