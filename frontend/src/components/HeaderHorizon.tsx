/** Cosmetic header art: Earth's edge seen from orbit, with a satellite that
 *  rises over the horizon, crosses and sets every 24 s, and a sunrise glint
 *  on the limb. CSS-animated (see `.horizon-*` in index.css): reduced motion
 *  parks the satellite at the top of its arc, and `paused` freezes it. */

// Earth's limb: an ellipse far wider than the strip, so only a gentle arc
// shows (y 22 at the centre, ~36 at the edges of the 560 x 36 view).
const LIMB = { cx: 280, cy: 342, rx: 900, ry: 320 };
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
        </defs>

        {/* Satellite first, so Earth hides it below the horizon */}
        <g className="horizon-sat-x">
          <g className="horizon-sat-y">
            <line x1="-9" y1="0" x2="9" y2="0" stroke="#8a9aa6" strokeWidth="0.6" />
            <rect x="-9.5" y="-1.4" width="6" height="2.8" fill="var(--color-beam)" opacity="0.9" />
            <rect x="3.5" y="-1.4" width="6" height="2.8" fill="var(--color-beam)" opacity="0.9" />
            <rect x="-2" y="-1.8" width="4" height="3.6" rx="0.6" fill="#dfe5ea" />
            <circle className="horizon-beacon" cx="0" cy="-2.6" r="0.9" fill="var(--color-sig-warn)" />
          </g>
        </g>

        {/* Atmosphere glow, then the planet and its rim */}
        <ellipse {...LIMB} fill="none" stroke="var(--color-beam)" strokeWidth="6" opacity="0.5" filter="url(#horizon-blur)" />
        <ellipse {...LIMB} fill="url(#horizon-earth)" />
        <ellipse {...LIMB} fill="none" stroke="var(--color-beam)" strokeWidth="1" opacity="0.9" />
        {CITY_LIGHTS.map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="0.7" fill="var(--color-brand-hi)" opacity="0.7" />
        ))}
        <ellipse className="horizon-glint" cx="430" cy="26.5" rx="28" ry="3.5" fill="url(#horizon-glint)" />
      </svg>
    </div>
  );
}
