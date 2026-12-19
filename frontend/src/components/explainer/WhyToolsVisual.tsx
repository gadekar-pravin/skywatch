import { useEffect, useId, useState } from 'react';
import { CodePanel } from './CodePanel';
import { VISIBILITY_CODE, VISIBILITY_LINES } from './codeSnippets';
import { useAmbient, useStepTicks } from './motion';
import { PUNE_RUN } from './runFacts';

interface Scene {
  angle: number;
  skyDark: boolean;
  issLit: boolean;
  title: string;
  count: string;
  verdict: string;
}

/** Three kinds of pass, seen from space. Angles turn Pune and the ISS round
 *  Earth (0° = top, clockwise); the Sun shines from the left. */
const SCENES: readonly Scene[] = [
  {
    angle: -50,
    skyDark: false,
    issLit: true,
    title: 'Daytime pass',
    count: `${PUNE_RUN.daylight} of ${PUNE_RUN.passes}`,
    verdict: 'Not visible: the sky is too bright',
  },
  {
    angle: 22,
    skyDark: true,
    issLit: true,
    title: 'Just after sunset or before dawn',
    count: `${PUNE_RUN.qualifying} of ${PUNE_RUN.passes}`,
    verdict: "Potentially visible, if clouds allow. None of Pune's 9 passes were this kind",
  },
  {
    angle: 118,
    skyDark: true,
    issLit: false,
    title: 'Middle of the night',
    count: `${PUNE_RUN.inShadow} of ${PUNE_RUN.passes}`,
    verdict: "Not visible: the ISS is in Earth's shadow",
  },
];
const DURATIONS = [4600, 4600, 4600];
const REST_STEP = 1; // the dusk scene states the rule
const TURN_MS = 2200; // matches .xp-turn in explainer.css

const EX = 250; // Earth centre
const EY = 150;
const ER = 72; // Earth radius
const OR = 120; // orbit radius (not to scale)
const RAY_YS = [24, 46, 68, 90, 112, 134, 156, 178, 200, 222, 244, 266];

function Lamp({ on, label }: { on: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <span
        aria-hidden="true"
        className={`xp-swap grid size-6 shrink-0 place-items-center rounded-full border text-[12px] font-bold ${
          on
            ? 'border-sig-ok bg-sig-ok/20 text-sig-ok shadow-[0_0_14px_rgba(153,176,42,0.45)]'
            : 'border-sig-warn/70 bg-sig-warn/10 text-sig-warn'
        }`}
      >
        {on ? '✓' : '✕'}
      </span>
      <span className="text-[12.5px] text-body">
        {label}{' '}
        <strong className={`xp-swap font-mono ${on ? 'text-sig-ok' : 'text-sig-warn'}`}>
          {on ? 'Yes' : 'No'}
        </strong>
      </span>
    </div>
  );
}

/** Section 2 centerpiece: a chatbot's generic reply next to a Sun-Earth
 *  cutaway that shows the two conditions a visible pass needs. */
export function WhyToolsVisual() {
  const uid = useId().replace(/:/g, '');
  const { ref, running, reduced } = useAmbient<HTMLDivElement>();
  const { step, tick } = useStepTicks(DURATIONS, running, reduced, REST_STEP);
  const turns = Math.floor(tick / SCENES.length);
  const angle = SCENES[step].angle + 360 * turns;
  // Lamps and labels switch once Pune and the ISS have finished turning.
  const [settledStep, setSettledStep] = useState(step);
  useEffect(() => {
    if (reduced) return;
    // Paused: settle at once (CSS also finishes the turn instantly).
    const id = window.setTimeout(() => setSettledStep(step), running ? TURN_MS : 0);
    return () => window.clearTimeout(id);
  }, [step, running, reduced]);
  const shownStep = reduced || !running ? step : settledStep;
  const scene = SCENES[shownStep];
  const visible = scene.skyDark && scene.issLit;
  // The ISS itself changes mid-turn, as it crosses the shadow's edge.
  const issLitNow = SCENES[step].issLit;

  return (
    <div
      ref={ref}
      data-run={running}
      className="xp-vis grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,2fr)]"
    >
      {/* Without tools */}
      <div className="flex flex-col border border-dashed border-sig-warn/50 bg-void/70 p-3.5">
        <div className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-sig-warn">
          Chatbot, no tools
        </div>
        <div className="mt-3 space-y-2.5">
          <p className="ml-6 border border-line bg-deck px-3 py-2 text-[12.5px] leading-snug text-ink">
            Find the best naked-eye ISS pass from {PUNE_RUN.place} in the next 72 hours, avoiding clouds and daylight.
          </p>
          <div className="mr-6 flex gap-2">
            <span
              aria-hidden="true"
              className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border border-edge font-mono text-[10px] text-mute"
            >
              AI
            </span>
            <p className="border border-line bg-panel px-3 py-2 text-[12.5px] leading-snug text-mute">
              Exact passes can&apos;t be predicted from memory. Check a tracking
              site closer to the date.
            </p>
          </div>
        </div>
        <ul className="mt-auto space-y-1 pt-3 font-mono text-[11.5px] text-mute">
          <li><span className="text-sig-warn">✕</span> No pass times</li>
          <li><span className="text-sig-warn">✕</span> No cloud forecast</li>
          <li><span className="text-sig-warn">✕</span> Can&apos;t remind you later</li>
        </ul>
        <p className="mt-2 text-[10.5px] text-dim">Summary of the recorded no-tools answer.</p>
      </div>

      {/* With tools: the geometry SkyWatch actually computes */}
      <div className="grid grid-cols-1 gap-3 border border-line bg-void/70 p-3.5 md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div>
          <div className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-sig-ok">
            SkyWatch, with tools
          </div>
          <svg
            viewBox="0 0 520 300"
            role="img"
            aria-label="Side view of the Sun, Earth and the ISS, not to scale. Sunlight comes from the left and Earth casts a shadow to the right. You can see the ISS only when Pune's sky is dark and the ISS is still in sunlight, which happens just after sunset or before dawn."
            className="mt-2 block h-auto w-full"
          >
            <defs>
              <radialGradient id={`${uid}-sun`} cx="0" cy="0.5" r="1">
                <stop offset="0" stopColor="#f3d27a" stopOpacity="0.55" />
                <stop offset="0.5" stopColor="#e0b43a" stopOpacity="0.08" />
                <stop offset="1" stopColor="#e0b43a" stopOpacity="0" />
              </radialGradient>
              <linearGradient id={`${uid}-shadow`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#000d11" stopOpacity="0.85" />
                <stop offset="1" stopColor="#000d11" stopOpacity="0.15" />
              </linearGradient>
              <linearGradient id={`${uid}-day`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#3a8fb0" />
                <stop offset="1" stopColor="#1f6c84" />
              </linearGradient>
              <clipPath id={`${uid}-earth`}>
                <circle cx={EX} cy={EY} r={ER} />
              </clipPath>
            </defs>

            <rect width="520" height="300" fill={`url(#${uid}-sun)`} />

            {/* Sunlight rays stop at Earth's day side */}
            <g aria-hidden="true" stroke="#e0b43a" strokeWidth="1.2" strokeDasharray="6 10">
              {RAY_YS.map((y) => {
                const dy = Math.abs(y - EY);
                const end = dy < ER ? EX - Math.sqrt(ER * ER - dy * dy) : 520;
                return (
                  <line
                    key={y}
                    x1="0"
                    y1={y}
                    x2={end}
                    y2={y}
                    strokeOpacity={dy < ER ? 0.55 : 0.3}
                    className="xp-rays"
                  />
                );
              })}
            </g>
            <text x="12" y="16" fontSize="12" fill="#e0b43a" fontWeight="600" letterSpacing="1.5">
              SUNLIGHT →
            </text>

            {/* Earth's shadow */}
            <rect x={EX} y={EY - ER} width={520 - EX} height={ER * 2} fill={`url(#${uid}-shadow)`} />
            <g stroke="var(--color-edge)" strokeDasharray="3 4">
              <line x1={EX} y1={EY - ER} x2="520" y2={EY - ER} />
              <line x1={EX} y1={EY + ER} x2="520" y2={EY + ER} />
            </g>
            <text x="508" y={EY + 4} textAnchor="end" fontSize="12" fill="var(--color-mute)" letterSpacing="1">
              EARTH&apos;S SHADOW
            </text>

            {/* Orbit */}
            <circle cx={EX} cy={EY} r={OR} fill="none" stroke="var(--color-beam)" strokeOpacity="0.16" strokeWidth="6" />
            <circle cx={EX} cy={EY} r={OR} fill="none" stroke="var(--color-beam)" strokeOpacity="0.6" strokeDasharray="4 5" />

            {/* Earth: night side, lit day side, atmosphere rim */}
            <circle cx={EX} cy={EY} r={ER + 3} fill="none" stroke="var(--color-beam)" strokeOpacity="0.28" strokeWidth="5" />
            <circle cx={EX} cy={EY} r={ER} fill="#06303a" />
            <g clipPath={`url(#${uid}-earth)`}>
              <rect x={EX - ER} y={EY - ER} width={ER} height={ER * 2} fill={`url(#${uid}-day)`} />
              {[-40, -14, 14, 40].map((dy) => (
                <ellipse key={dy} cx={EX} cy={EY + dy} rx={ER} ry={6} fill="none" stroke="#fdf6e3" strokeOpacity="0.12" />
              ))}
            </g>
            <line x1={EX} y1={EY - ER} x2={EX} y2={EY + ER} stroke="#fdf6e3" strokeOpacity="0.35" strokeDasharray="2 3" />

            {/* Pune and the ISS turn together */}
            <g
              className="xp-rot xp-turn"
              style={{ transformOrigin: `${EX}px ${EY}px`, transform: `rotate(${angle}deg)` }}
            >
              <line
                x1={EX}
                y1={EY - ER}
                x2={EX}
                y2={EY - OR + 6}
                stroke={visible ? 'var(--color-sig-ok)' : 'var(--color-mute)'}
                strokeOpacity="0.8"
                strokeDasharray="2 3"
                className="xp-swap"
              />
              <circle cx={EX} cy={EY - ER} r="4.5" fill="var(--color-sig-ok)" stroke="#002b36" strokeWidth="1.5" />
              <g
                className="xp-swap"
                style={{ transitionDelay: '1.1s' }}
                opacity={issLitNow ? 1 : 0}
              >
                <circle cx={EX} cy={EY - OR} r="15" fill="#e0b43a" fillOpacity="0.22" className="xp-breathe" />
              </g>
              <g transform={`translate(${EX} ${EY - OR})`}>
                <g
                  className="xp-swap"
                  style={{ transitionDelay: '1.1s' }}
                  fill={issLitNow ? '#f3d27a' : '#00141a'}
                  stroke={issLitNow ? '#fdf6e3' : 'var(--color-mute)'}
                  strokeWidth="0.8"
                >
                  <rect x="-12" y="-3" width="8" height="6" />
                  <rect x="4" y="-3" width="8" height="6" />
                  <rect x="-4" y="-2.5" width="8" height="5" />
                </g>
              </g>
              {/* Labels stay upright while the group turns */}
              <g
                className="xp-rot xp-turn"
                style={{ transformOrigin: `${EX}px ${EY - ER + 18}px`, transform: `rotate(${-angle}deg)` }}
              >
                <text x={EX} y={EY - ER + 22} textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--color-sig-ok)" paintOrder="stroke" stroke="#002b36" strokeWidth="3">
                  PUNE
                </text>
              </g>
              <g
                className="xp-rot xp-turn"
                style={{ transformOrigin: `${EX}px ${EY - OR - 18}px`, transform: `rotate(${-angle}deg)` }}
              >
                <text x={EX} y={EY - OR - 14} textAnchor="middle" fontSize="11" fontWeight="700" fill="#fdf6e3" paintOrder="stroke" stroke="#002b36" strokeWidth="3">
                  ISS
                </text>
              </g>
            </g>
          </svg>
          <p className="mt-1 font-mono text-[10.5px] text-dim">Not to scale · the ISS orbits about 420 km up</p>
        </div>

        {/* The two conditions, as indicator lamps */}
        <div className="flex flex-col gap-3">
          <div>
            <div className="font-mono text-[11px] uppercase tracking-[0.12em] text-mute">
              {scene.title}
            </div>
            <div className="mt-2 space-y-2">
              <Lamp on={scene.skyDark} label="Is Pune's sky dark?" />
              <Lamp on={scene.issLit} label="Is sunlight on the ISS?" />
            </div>
          </div>
          <div
            className={`xp-swap border px-3 py-2 text-[12.5px] font-semibold ${
              visible
                ? 'border-sig-ok/70 bg-sig-ok/10 text-sig-ok'
                : 'border-sig-warn/60 bg-sig-warn/10 text-sig-warn'
            }`}
          >
            {scene.verdict}
          </div>
          <ul className="mt-auto space-y-1 border-t border-line pt-2.5" aria-label="The recorded Pune passes by kind">
            {SCENES.map((s, i) => (
              <li
                key={s.title}
                className={`xp-swap flex items-baseline justify-between gap-2 font-mono text-[11.5px] ${
                  i === shownStep ? 'text-white' : 'text-dim'
                }`}
              >
                <span>{s.title}</span>
                <span className={i === shownStep ? 'text-beam' : ''}>{s.count}</span>
              </li>
            ))}
            <li className="pt-0.5 text-[10.5px] text-dim">Counts from the recorded {PUNE_RUN.windowHours}-hour Pune run.</li>
          </ul>
        </div>
        <div className="md:col-span-2">
          <CodePanel
            title="backend/app/tools/scoring.py"
            lines={VISIBILITY_CODE}
            active={new Set(VISIBILITY_LINES[shownStep])}
            caption="The two lamps are these two checks. Clouds are checked only after both pass."
          />
        </div>
      </div>
    </div>
  );
}
