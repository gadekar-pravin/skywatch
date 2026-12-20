/** Cosmetic header art: Earth's edge seen from orbit, with a satellite that
 *  circles a faint orbit above the horizon once every 120 s, always in view,
 *  and a sunrise glint on the limb. CSS-animated (see `.horizon-*` in
 *  index.css): reduced motion parks the satellite at the front of its orbit,
 *  and `paused` freezes it. */

// Earth's limb: an ellipse far wider than the strip, so only a gentle arc
// shows (y 22 at the centre, ~36 at the edges of the 560 x 36 view).
const LIMB = { cx: 280, cy: 342, rx: 900, ry: 320 };
// The satellite's orbit, seen almost edge-on: x 30–530, y 5 (far) to 17 (near).
// The keyframes in index.css trace the same ellipse.
const ORBIT = { cx: 280, cy: 11, rx: 250, ry: 6 };
const CITY_LIGHTS: [number, number][] = [
  [120, 34],
  [180, 31],
  [205, 33],
  [340, 30],
  [372, 33],
  [395, 31],
];

export function HeaderHorizon({ paused = false }: { paused?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={`horizon hidden min-w-0 flex-[1_1_0] justify-center md:flex ${
        paused ? 'horizon-paused' : ''
      }`}
    >
      <svg
        viewBox="0 0 560 36"
        preserveAspectRatio="xMidYMid meet"
        className="h-9 w-full max-w-[560px]"
      >
        <defs>
          <linearGradient id="horizon-earth" x1="0" y1="22" x2="0" y2="36" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#1a5272" />
            <stop offset="1" stopColor="#0d2230" />
          </linearGradient>
          <radialGradient id="horizon-glint">
            <stop offset="0" stopColor="#fff3c4" stopOpacity="0.95" />
            <stop offset="0.4" stopColor="var(--color-brand-hi)" stopOpacity="0.5" />
            <stop offset="1" stopColor="var(--color-brand-hi)" stopOpacity="0" />
          </radialGradient>
          <filter id="horizon-blur" x="-5%" y="-5%" width="110%" height="110%">
            <feGaussianBlur stdDeviation="2" />
          </filter>
          {/* Soft halo so the satellite reads against the dark header */}
          <filter id="horizon-sat-glow" x="-50%" y="-150%" width="200%" height="400%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="1.4" result="halo" />
            <feMerge>
              <feMergeNode in="halo" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Atmosphere glow, then the planet and its rim */}
        <ellipse {...LIMB} fill="none" stroke="var(--color-beam)" strokeWidth="6" opacity="0.5" filter="url(#horizon-blur)" />
        <ellipse {...LIMB} fill="url(#horizon-earth)" />
        <ellipse {...LIMB} fill="none" stroke="var(--color-beam)" strokeWidth="1" opacity="0.9" />
        {CITY_LIGHTS.map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="0.7" fill="var(--color-brand-hi)" opacity="0.7" />
        ))}
        <ellipse className="horizon-glint" cx="430" cy="26.5" rx="28" ry="3.5" fill="url(#horizon-glint)" />

        {/* The faint orbit and the satellite going round it: the near half
            runs low across the strip, the far half higher, smaller and
            dimmer. It stays above the horizon, so it's always in view. */}
        <ellipse {...ORBIT} fill="none" stroke="var(--color-beam)" strokeWidth="0.6" strokeDasharray="2 3" opacity="0.35" />
        <g className="horizon-sat-x">
          <g className="horizon-sat-y">
            <g className="horizon-sat-depth">
              <g filter="url(#horizon-sat-glow)">
                <line x1="-13" y1="0" x2="13" y2="0" stroke="#c4d2dc" strokeWidth="0.8" />
                <rect x="-14" y="-2.1" width="9" height="4.2" rx="0.4" fill="#7cc8f8" />
                <rect x="5" y="-2.1" width="9" height="4.2" rx="0.4" fill="#7cc8f8" />
                <line x1="-9.5" y1="-2.1" x2="-9.5" y2="2.1" stroke="#2b6f9c" strokeWidth="0.5" />
                <line x1="9.5" y1="-2.1" x2="9.5" y2="2.1" stroke="#2b6f9c" strokeWidth="0.5" />
                <rect x="-3" y="-2.7" width="6" height="5.4" rx="0.9" fill="#f4f7fa" />
              </g>
              <circle className="horizon-beacon" cx="0" cy="-3.8" r="1.2" fill="var(--color-sig-warn)" />
            </g>
          </g>
        </g>
      </svg>
    </div>
  );
}
