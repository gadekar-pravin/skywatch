import type { CSSProperties, ReactNode } from 'react';
import { CodePanel } from './CodePanel';
import { TOOLS_CODE, TOOLS_LINES } from './codeSnippets';
import { useAmbient, useStepClock } from './motion';
import { PUNE_RUN } from './runFacts';

export interface ToolInfo {
  title: string;
  plain: string;
  output: string;
  tool: string;
  artifact: string;
  source: string;
  desc: string;
  unused?: boolean;
}

export const TOOLS: readonly ToolInfo[] = [
  {
    title: 'Find location',
    plain: 'Turns “Pune” into an exact spot on the map.',
    output: `${PUNE_RUN.lat}, ${PUNE_RUN.lon} · ${PUNE_RUN.elevationM} m`,
    tool: 'geocode_location',
    artifact: 'geo_N',
    source: 'Open-Meteo Geocoding',
    desc: 'Resolves city names to latitude, longitude, elevation, and local timezone with disambiguation.',
  },
  {
    title: 'Get orbit (TLE)',
    plain: "Downloads the satellite's latest orbit data.",
    output: `${PUNE_RUN.satellite} · ${PUNE_RUN.tleAgeHours} h old`,
    tool: 'resolve_and_fetch_tle',
    artifact: 'tle_N',
    source: 'CelesTrak GP + SQLite cache',
    desc: 'Fetches current satellite orbital elements, catching ambiguous names like "ISS" before propagating.',
  },
  {
    title: 'Predict passes',
    plain: 'Works out when the satellite will cross your sky and whether it will be in sunlight.',
    output: `${PUNE_RUN.passes} passes in ${PUNE_RUN.windowHours} h`,
    tool: 'predict_satellite_passes',
    artifact: 'pass_N',
    source: 'Skyfield + SGP4 + Meeus solar',
    desc: 'Computes rise-to-set arcs, Earth-shadow sunlight fractions, ground tracks, and optional RF Doppler curves.',
  },
  {
    title: 'Check weather',
    plain: 'Looks up the cloud forecast for each pass, plus space weather.',
    output: `Clouds ${Math.min(...PUNE_RUN.cloudPct)}–${Math.max(...PUNE_RUN.cloudPct)}% · Kp ${PUNE_RUN.kp.toFixed(1)}`,
    tool: 'get_sky_weather_and_space_weather',
    artifact: 'wx_N',
    source: 'Open-Meteo + NOAA SWPC Kp',
    desc: 'Aligns hourly UTC cloud cover to predicted pass times and fetches the latest observed geomagnetic Kp index.',
  },
  {
    title: 'Rank passes',
    plain: 'Scores each pass from 0 to 100 and drops any that break your limits.',
    output: `0 of ${PUNE_RUN.passes} qualify`,
    tool: 'score_viewing_windows',
    artifact: 'score_N',
    source: 'Deterministic Python scorer',
    desc: 'Filters and scores passes (0–100) for optical viewing or radio downlinks without silently relaxing limits.',
  },
  {
    title: 'Arm alert',
    plain: 'Saves a reminder that a background watcher checks for you.',
    output: 'Not used in this run',
    tool: 'create_sky_alert',
    artifact: 'alert_N',
    source: 'SQLite + asyncio watcher',
    desc: 'Persists countdown, proximity, or Kp alert rules with in-app banners and optional server-only push channels.',
    unused: true,
  },
];

const STEP_MS = 2600;
const DURATIONS = TOOLS.map(() => STEP_MS);

/* ---------- Instruments (viewBox 0 0 120 64) ---------- */

function LocateInstrument() {
  return (
    <g>
      {[20, 40, 60, 80, 100].map((x) => (
        <line key={x} x1={x} y1="4" x2={x} y2="60" stroke="var(--color-line)" />
      ))}
      {[12, 32, 52].map((y) => (
        <line key={y} x1="6" y1={y} x2="114" y2={y} stroke="var(--color-line)" />
      ))}
      <g className="xp-act-lock">
        <circle cx="60" cy="32" r="13" fill="none" stroke="var(--color-beam)" strokeWidth="1.5" />
        <path d="M 60 13 V 22 M 60 42 V 51 M 41 32 H 50 M 70 32 H 79" stroke="var(--color-beam)" strokeWidth="1.5" />
      </g>
      <circle cx="60" cy="32" r="3.5" fill="var(--color-sig-ok)" />
    </g>
  );
}

function OrbitInstrument() {
  return (
    <g>
      <circle cx="60" cy="32" r="24" fill="none" stroke="var(--color-beam)" strokeOpacity="0.6" strokeDasharray="3 4" />
      <circle cx="60" cy="32" r="11" fill="#1f6c84" stroke="var(--color-beam)" strokeOpacity="0.5" />
      <g transform="translate(60 32)">
        <g className="xp-act-spin" style={{ transformBox: 'fill-box', transformOrigin: 'center' }}>
          <circle r="24" fill="none" stroke="none" />
          <circle cx="24" cy="0" r="3.5" fill="#f3d27a" />
        </g>
      </g>
      <text x="114" y="60" textAnchor="end" fontSize="10" fill="var(--color-mute)">
        {PUNE_RUN.tleAgeHours} h
      </text>
    </g>
  );
}

function PassesInstrument() {
  const arcs = [10, 13, 9, 16, 11, 14, 8, 12, 15];
  return (
    <g>
      <line x1="4" y1="54" x2="116" y2="54" stroke="var(--color-sig-fix)" strokeOpacity="0.7" />
      {arcs.map((h, i) => {
        const x = 8 + i * 12;
        return (
          <path
            key={i}
            d={`M ${x} 54 Q ${x + 6} ${54 - h * 2.6} ${x + 12} 54`}
            fill="none"
            stroke="var(--color-beam)"
            strokeWidth="1.6"
            pathLength={100}
            strokeDasharray="100"
            className="xp-act-draw"
            style={{ animationDelay: `${i * 0.09}s` }}
          />
        );
      })}
    </g>
  );
}

function WeatherInstrument() {
  const bars = PUNE_RUN.cloudPct;
  return (
    <g>
      <line x1="4" y1="56" x2="116" y2="56" stroke="var(--color-line)" />
      {bars.map((pct, i) => {
        const h = (pct / 100) * 44;
        return (
          <rect
            key={i}
            x={8 + i * 10}
            y={56 - h}
            width="6"
            height={h}
            fill="var(--color-mute)"
            fillOpacity={0.35 + pct / 250}
            className="xp-act-grow"
            style={{ animationDelay: `${i * 0.07}s` }}
          />
        );
      })}
      <text x="114" y="14" textAnchor="end" fontSize="10" fill="var(--color-sig-ok)">
        Kp {PUNE_RUN.kp.toFixed(0)}
      </text>
    </g>
  );
}

function RankInstrument() {
  // 9 passes sort into daylight and shadow bins; the visible bin stays empty.
  const dots = Array.from({ length: PUNE_RUN.passes }, (_, i) => i);
  const day = PUNE_RUN.daylight;
  return (
    <g>
      {[
        { x: 6, label: '☀', count: PUNE_RUN.daylight, color: 'var(--color-brand-hi)' },
        { x: 46, label: '◐', count: PUNE_RUN.inShadow, color: 'var(--color-mute)' },
        { x: 86, label: '✓', count: PUNE_RUN.qualifying, color: 'var(--color-sig-ok)' },
      ].map((b) => (
        <g key={b.x}>
          <rect x={b.x} y="16" width="30" height="34" fill="none" stroke="var(--color-line)" />
          <text x={b.x + 15} y="61" textAnchor="middle" fontSize="10" fill={b.color}>
            {b.label} {b.count}
          </text>
        </g>
      ))}
      {dots.map((i) => {
        const inDay = i < day;
        const j = inDay ? i : i - day;
        const x = (inDay ? 6 : 46) + 10 + (j % 2) * 10;
        const y = 24 + Math.floor(j / 2) * 9;
        const fromX = 8 + i * 12 - x;
        return (
          <circle
            key={i}
            cx={x}
            cy={y}
            r="3.2"
            fill={inDay ? 'var(--color-brand-hi)' : 'var(--color-mute)'}
            className="xp-act-sort"
            style={{ '--xp-from-x': `${fromX}px`, '--xp-from-y': `${-y + 7}px` } as CSSProperties}
          />
        );
      })}
    </g>
  );
}

function AlertInstrument() {
  return (
    <g>
      <circle cx="60" cy="30" r="16" fill="none" stroke="var(--color-dim)" className="xp-act-ping" />
      <path
        d="M 50 38 Q 50 20 60 18 Q 70 20 70 38 L 73 42 H 47 Z"
        fill="none"
        stroke="var(--color-mute)"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <circle cx="60" cy="46" r="2.5" fill="var(--color-mute)" />
    </g>
  );
}

const INSTRUMENTS: readonly (() => ReactNode)[] = [
  LocateInstrument,
  OrbitInstrument,
  PassesInstrument,
  WeatherInstrument,
  RankInstrument,
  AlertInstrument,
];

/* ---------- Pipeline ---------- */

const NODES = [
  { x: 10, y: 8, label: 'geo_1', sub: 'location' },
  { x: 10, y: 60, label: 'tle_1', sub: 'orbit' },
  { x: 205, y: 34, label: 'pass_1', sub: '9 passes' },
  { x: 385, y: 34, label: 'wx_1', sub: 'clouds' },
  { x: 565, y: 34, label: '0 qualify', sub: 'ranking', warn: true },
  { x: 565, y: 96, label: 'alert', sub: 'optional', dim: true },
] as const;
const NW = 140;
const NH = 44;
const mid = (i: number) => ({ x: NODES[i].x + NW / 2, y: NODES[i].y + NH / 2 });
const right = (i: number) => ({ x: NODES[i].x + NW, y: NODES[i].y + NH / 2 });
const left = (i: number) => ({ x: NODES[i].x, y: NODES[i].y + NH / 2 });
const EDGES: ReadonlyArray<{ from: number; to: number; d: string; dashed?: boolean }> = [
  { from: 0, to: 2, d: `M ${right(0).x} ${right(0).y} C 180 ${right(0).y}, 175 ${left(2).y}, ${left(2).x} ${left(2).y}` },
  { from: 1, to: 2, d: `M ${right(1).x} ${right(1).y} C 180 ${right(1).y}, 175 ${left(2).y}, ${left(2).x} ${left(2).y}` },
  { from: 2, to: 3, d: `M ${right(2).x} ${right(2).y} L ${left(3).x} ${left(3).y}` },
  { from: 3, to: 4, d: `M ${right(3).x} ${right(3).y} L ${left(4).x} ${left(4).y}` },
  { from: 2, to: 4, d: `M ${mid(2).x} ${NODES[2].y} C ${mid(2).x} -6, ${mid(4).x} -6, ${mid(4).x} ${NODES[4].y}` },
  { from: 4, to: 5, d: `M ${mid(4).x} ${NODES[4].y + NH} L ${mid(5).x} ${NODES[5].y}`, dashed: true },
];

function Pipeline({ active }: { active: number }) {
  return (
    <svg
      viewBox="0 0 720 146"
      role="img"
      aria-label="How the tools pass results along: location and orbit feed the pass prediction, which feeds the weather check, and both feed the ranking. An alert is optional and was not used in this run."
      className="mx-auto hidden h-auto w-full max-w-[720px] md:block"
    >
      {EDGES.map((e, i) => {
        const on = e.to === active;
        return (
          <g key={i}>
            <path d={e.d} fill="none" stroke="var(--color-beam)" strokeOpacity={on ? 0.22 : 0} strokeWidth="7" className="xp-swap" />
            <path
              d={e.d}
              fill="none"
              stroke={on ? 'var(--color-beam)' : 'var(--color-edge)'}
              strokeWidth={on ? 2 : 1.4}
              strokeDasharray={e.dashed || on ? '5 3' : undefined}
              className={on ? 'xp-swap xp-march' : 'xp-swap'}
            />
          </g>
        );
      })}
      {NODES.map((n, i) => {
        const on = i === active;
        const tone = 'warn' in n ? 'var(--color-sig-warn)' : 'dim' in n ? 'var(--color-dim)' : 'var(--color-beam)';
        return (
          <g key={n.label} opacity={'dim' in n ? 0.6 : 1}>
            {on && <rect x={n.x - 4} y={n.y - 4} width={NW + 8} height={NH + 8} fill="none" stroke={tone} strokeOpacity="0.3" strokeWidth="5" />}
            <rect
              x={n.x}
              y={n.y}
              width={NW}
              height={NH}
              fill="var(--color-panel)"
              stroke={on ? tone : 'var(--color-control)'}
              strokeDasharray={'dim' in n ? '4 3' : undefined}
              className="xp-swap"
            />
            <text x={n.x + 12} y={n.y + 19} fontSize="14" fontWeight="700" fill={tone}>
              {n.label}
            </text>
            <text x={n.x + 12} y={n.y + 36} fontSize="11.5" fill="var(--color-mute)">
              {n.sub}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Section 4: a pipeline of the recorded run's results above six tool cards,
 *  each with a small instrument. One card at a time comes alive. */
export function ToolsVisual() {
  const { ref, running, reduced } = useAmbient<HTMLDivElement>();
  const active = useStepClock(DURATIONS, running, reduced, -1);

  return (
    <div ref={ref} data-run={running} className="xp-vis space-y-3">
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="flex flex-col justify-center border border-line bg-void/70 px-3 py-2.5">
          <Pipeline active={active} />
          <p className="font-mono text-[11px] text-dim md:mt-1">
            In the Pune run, results flowed left to right. Ranking found no pass
            to recommend, and no alert was requested.
          </p>
        </div>
        <CodePanel
          title="the Pune run's tool calls"
          lines={TOOLS_CODE}
          active={active >= 0 ? new Set(TOOLS_LINES[active]) : undefined}
        />
      </div>
      <ol className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {TOOLS.map((t, i) => {
          const Instrument = INSTRUMENTS[i];
          const on = i === active;
          return (
            <li
              key={t.tool}
              data-active={on}
              className={`xp-tool xp-swap flex flex-col border bg-void/70 p-3 ${
                on ? 'border-beam shadow-[0_0_0_1px_rgba(74,163,224,0.35),0_0_22px_rgba(74,163,224,0.12)]' : 'border-line'
              } ${t.unused ? 'opacity-75' : ''}`}
            >
              <div className="flex items-start gap-3">
                <svg viewBox="0 0 120 64" aria-hidden="true" className="h-16 w-[120px] shrink-0 border border-line/70 bg-panel">
                  <Instrument />
                </svg>
                <div className="min-w-0">
                  <div className="font-mono text-[10.5px] text-dim">Tool {i + 1}</div>
                  <h3 className="text-[13.5px] font-semibold text-white">{t.title}</h3>
                  <p className="mt-0.5 text-[12px] leading-snug text-mute">{t.plain}</p>
                </div>
              </div>
              <div
                className={`mt-2.5 flex items-center justify-between gap-2 border-t border-line/60 pt-2 font-mono text-[11.5px] ${
                  t.unused ? 'text-dim' : i === 4 ? 'text-sig-warn' : 'text-sig-fix'
                }`}
              >
                <span>
                  <span className="text-dim">Pune → </span>
                  {t.output}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
