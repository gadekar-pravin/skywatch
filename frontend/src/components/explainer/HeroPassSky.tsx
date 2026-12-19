import { useId } from 'react';
import { useAmbient, useStepClock } from './motion';
import { PUNE_RUN } from './runFacts';

/** Order of the recorded run's 9 passes. P1-P5 come from the pass list; P6-P8
 *  from their weather hours (10:30, 11:30 and 01:30 IST); P9 is the 5th
 *  daylight pass by count. */
const PASSES: ReadonlyArray<'day' | 'night'> = [
  'night',
  'night',
  'day',
  'day',
  'night',
  'day',
  'day',
  'night',
  'day',
];
const PASS_MS = 3400;
const DURATIONS = [...PASSES.map(() => PASS_MS), 5200];
const TALLY_STEP = PASSES.length;

// Pass arc: part of a circle centred below the horizon.
const CX = 300;
const CY = 520;
const R = 400;
const HORIZON = 232;
const ARC_DEG = 50;
const arcPt = (deg: number) => ({
  x: CX + R * Math.sin((deg * Math.PI) / 180),
  y: CY - R * Math.cos((deg * Math.PI) / 180),
});
const A0 = arcPt(-ARC_DEG);
const A1 = arcPt(ARC_DEG);
const ARC_PATH = `M ${A0.x.toFixed(1)} ${A0.y.toFixed(1)} A ${R} ${R} 0 0 1 ${A1.x.toFixed(1)} ${A1.y.toFixed(1)}`;

const STARS: ReadonlyArray<[number, number, number]> = [
  [40, 30, 1.2], [92, 72, 0.9], [130, 22, 1.4], [176, 98, 0.8], [214, 44, 1.1],
  [262, 16, 0.9], [318, 58, 1.3], [356, 26, 0.8], [402, 84, 1.0], [446, 36, 1.4],
  [488, 110, 0.9], [528, 62, 1.1], [566, 24, 0.9], [70, 134, 0.8], [150, 160, 1.0],
  [236, 138, 0.8], [384, 150, 0.9], [470, 172, 0.8], [556, 146, 1.2], [24, 190, 0.8],
  [580, 196, 0.9], [110, 202, 0.7], [520, 210, 0.7], [292, 104, 0.7],
];

/** Pune skyline: [x, width, height] blocks along the horizon. */
const SKYLINE: ReadonlyArray<[number, number, number]> = [
  [0, 34, 10], [34, 18, 22], [52, 26, 14], [78, 14, 30], [92, 30, 18], [122, 22, 26],
  [144, 34, 12], [178, 16, 36], [194, 26, 20], [220, 30, 14], [250, 20, 24],
  [328, 22, 18], [350, 14, 32], [364, 30, 16], [394, 18, 26], [412, 34, 12],
  [446, 16, 40], [462, 26, 22], [488, 22, 14], [510, 30, 28], [540, 20, 16],
  [560, 40, 22],
];
const SKYLINE_PATH =
  `M 0 ${HORIZON + 40} ` +
  SKYLINE.map(
    ([x, w, h]) => `L ${x} ${HORIZON - h} L ${x + w} ${HORIZON - h}`
  ).join(' ') +
  ` L 600 ${HORIZON - 22} L 600 ${HORIZON + 40} Z`;

/** Hero visual: the sky over Pune during each of the recorded run's 9 ISS
 *  passes. Daytime passes are lost in a bright sky; night passes happen while
 *  the ISS is in Earth's shadow. Ends on the tally: 0 of 9 visible. */
export function HeroPassSky() {
  const uid = useId().replace(/:/g, '');
  const { ref, running, reduced } = useAmbient<HTMLDivElement>();
  const step = useStepClock(DURATIONS, running, reduced, TALLY_STEP);
  const tally = step === TALLY_STEP;
  const kind = tally ? 'night' : PASSES[step];
  const isDay = kind === 'day';
  const verdict = isDay
    ? '✕ Sunlit, but the sky is too bright to spot it'
    : '✕ Sky is dark, but the ISS is in Earth’s shadow';

  const label = `Schematic sky over ${PUNE_RUN.place} during the ISS's ${PUNE_RUN.passes} passes in the recorded ${PUNE_RUN.windowHours}-hour window: ${PUNE_RUN.daylight} were in daylight, too bright to see, and ${PUNE_RUN.inShadow} were at night while the ISS was in Earth's shadow, so ${PUNE_RUN.qualifying} were visible.`;

  return (
    <figure className="m-0 space-y-2.5">
      <div
        ref={ref}
        data-run={running}
        className="xp-vis relative overflow-hidden border border-line bg-void"
      >
        <svg
          viewBox="0 0 600 270"
          role="img"
          aria-label={label}
          className="block h-auto w-full"
        >
          <defs>
            <linearGradient id={`${uid}-night`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#001820" />
              <stop offset="1" stopColor="#063a47" />
            </linearGradient>
            <linearGradient id={`${uid}-day`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#2b6a84" />
              <stop offset="0.7" stopColor="#6f9fac" />
              <stop offset="1" stopColor="#b9c9b8" />
            </linearGradient>
            <radialGradient id={`${uid}-sun`}>
              <stop offset="0" stopColor="#fdf6e3" />
              <stop offset="0.18" stopColor="#f3d27a" />
              <stop offset="0.45" stopColor="#e0b43a" stopOpacity="0.35" />
              <stop offset="1" stopColor="#e0b43a" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={`${uid}-glow`}>
              <stop offset="0" stopColor="#e0b43a" stopOpacity="0.7" />
              <stop offset="1" stopColor="#e0b43a" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Sky: night base with a day layer that fades in */}
          <rect width="600" height="270" fill={`url(#${uid}-night)`} />
          <rect
            width="600"
            height="270"
            fill={`url(#${uid}-day)`}
            className="xp-fade"
            opacity={isDay ? 1 : 0}
          />
          <circle
            cx="530"
            cy="46"
            r="90"
            fill={`url(#${uid}-sun)`}
            className="xp-fade"
            opacity={isDay ? 1 : 0}
          />

          <g className="xp-fade" opacity={isDay ? 0 : 1} aria-hidden="true">
            {STARS.map(([x, y, r], i) => (
              <circle
                key={i}
                cx={x}
                cy={y}
                r={r}
                fill="#fdf6e3"
                className={i % 3 === 0 ? 'xp-twinkle' : undefined}
                style={{ animationDelay: `${(i % 5) * 0.9}s` }}
                opacity={0.8}
              />
            ))}
          </g>

          {/* Elevation rings, faint, like the console's sky plot */}
          <g aria-hidden="true" fill="none" strokeWidth="1">
            {[150, 270].map((r) => (
              <path
                key={r}
                d={`M ${CX - r} ${HORIZON} A ${r} ${r * 0.62} 0 0 1 ${CX + r} ${HORIZON}`}
                stroke={isDay ? '#fdf6e3' : 'var(--color-edge)'}
                strokeOpacity={isDay ? 0.25 : 0.8}
                strokeDasharray="2 6"
                className="xp-swap"
              />
            ))}
          </g>

          {/* The pass track: wide faint stroke as glow, crisp dashed line on top */}
          <path
            d={ARC_PATH}
            fill="none"
            stroke="var(--color-beam)"
            strokeOpacity="0.18"
            strokeWidth="7"
          />
          <path
            d={ARC_PATH}
            fill="none"
            stroke={isDay ? '#fdf6e3' : 'var(--color-beam)'}
            strokeOpacity={isDay ? 0.55 : 0.75}
            strokeWidth="1.5"
            strokeDasharray="6 6"
            className="xp-swap"
          />

          {/* The ISS, crossing once per pass */}
          {!tally && (
            <g
              key={step}
              className="xp-rot xp-pass"
              style={{ transformOrigin: `${CX}px ${CY}px` }}
            >
              <g transform={`translate(${CX} ${CY - R})`}>
                {isDay ? (
                  // Sunlit, but washed out by the bright sky
                  <g opacity="0.42">
                    <rect x="-13" y="-3" width="9" height="6" fill="#fdf6e3" />
                    <rect x="4" y="-3" width="9" height="6" fill="#fdf6e3" />
                    <rect x="-4" y="-2.5" width="8" height="5" fill="#fdf6e3" />
                  </g>
                ) : (
                  // In Earth's shadow: no sunlight to reflect
                  <g fill="#00141a" stroke="var(--color-mute)" strokeWidth="1" strokeDasharray="2 1.5">
                    <rect x="-13" y="-3" width="9" height="6" />
                    <rect x="4" y="-3" width="9" height="6" />
                    <rect x="-4" y="-2.5" width="8" height="5" />
                  </g>
                )}
              </g>
            </g>
          )}

          {/* Ground and city */}
          <path d={SKYLINE_PATH} fill="#011a21" />
          <line
            x1="0"
            y1={HORIZON}
            x2="600"
            y2={HORIZON}
            stroke="var(--color-sig-fix)"
            strokeOpacity="0.55"
          />
          <g transform={`translate(${CX} ${HORIZON})`}>
            <circle r="11" fill="none" stroke="var(--color-sig-ok)" className="xp-ping" />
            <circle r="4" fill="var(--color-sig-ok)" />
            <line y1="0" y2="20" stroke="var(--color-sig-ok)" strokeWidth="1.5" />
          </g>
        </svg>

        {/* Readouts are HTML so they stay legible when the SVG scales down */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2.5 sm:p-3">
          <span className="border border-line bg-void/85 px-2 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-ink">
            {tally ? `${PUNE_RUN.windowHours} h over ${PUNE_RUN.place}` : `ISS pass ${step + 1} of ${PUNE_RUN.passes}`}
          </span>
          {!tally && (
            <span
              className={`xp-swap border bg-void/85 px-2 py-1 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] ${
                isDay ? 'border-brand/60 text-brand-hi' : 'border-edge text-mute'
              }`}
            >
              {isDay ? '☀ Daytime' : '☾ Night'}
            </span>
          )}
        </div>

        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-[30%] flex justify-center px-3">
          {tally ? (
            <div className="xp-enter border border-sig-warn/60 bg-void/90 px-4 py-2.5 text-center shadow-[0_0_24px_rgba(232,128,62,0.18)]">
              <div className="font-mono text-2xl font-bold text-white sm:text-3xl">
                {PUNE_RUN.qualifying} of {PUNE_RUN.passes} visible
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-body sm:text-xs">
                {PUNE_RUN.daylight} in daylight · {PUNE_RUN.inShadow} in Earth&apos;s shadow
              </div>
            </div>
          ) : (
            <span
              key={`verdict-${step}`}
              className="xp-enter hidden border border-line bg-void/85 px-2.5 py-1 font-mono text-xs text-body sm:inline"
            >
              {verdict}
            </span>
          )}
        </div>
        <span aria-hidden="true" className="pointer-events-none absolute bottom-1.5 left-3 font-mono text-[10.5px] font-semibold tracking-[0.14em] text-sig-ok">
          PUNE · {PUNE_RUN.lat} {PUNE_RUN.lon}
        </span>
      </div>

      {/* On phones the verdict sits under the sky so it doesn't hide the pass */}
      {!tally && (
        <p aria-hidden="true" className="m-0 font-mono text-[11.5px] text-body sm:hidden">
          {verdict}
        </p>
      )}

      {/* The 9 passes as a tally strip */}
      <ol className="grid grid-cols-9 gap-1" aria-label="The 9 passes">
        {PASSES.map((k, i) => {
          const seen = tally || i <= step;
          const current = !tally && i === step;
          return (
            <li
              key={i}
              className={`xp-swap flex flex-col items-center border py-1 font-mono text-[10.5px] ${
                current
                  ? 'border-beam bg-beam/10 text-white'
                  : seen
                    ? 'border-line bg-void/70 text-mute'
                    : 'border-line/50 text-dim'
              }`}
            >
              <span aria-hidden="true" className={k === 'day' ? 'text-brand-hi' : 'text-mute'}>
                {k === 'day' ? '☀' : '◐'}
              </span>
              <span>
                P{i + 1}
                <span className="sr-only">{k === 'day' ? ', daylight' : ", Earth's shadow"}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <figcaption className="font-mono text-[11px] text-dim">
        Recorded run, {PUNE_RUN.recordedOn} · schematic sky, not to scale · ☀ daylight ◐ ISS in Earth&apos;s shadow
      </figcaption>
    </figure>
  );
}
