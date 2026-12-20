import type { CSSProperties } from 'react';
import { CodePanel } from './CodePanel';
import { FIX_CODE, FIX_SLOTS, LOOP_CODE, LOOP_LINES } from './codeSnippets';
import { useAmbient, useStepClock } from './motion';
import { ISS_AMBIGUITY, PUNE_RUN } from './runFacts';

interface Lap {
  tool: string;
  /** Index into LOOP_LINES.tools: the tool this lap calls. */
  toolIndex: number;
  ticket: string;
  result: string;
  /** Tickets from earlier laps that this call was given as arguments. */
  uses: readonly string[];
  error?: boolean;
}

/** The recorded Pune run's five tool calls, one per lap of the loop. `uses`
 *  matches the arguments in logs/run_20261219_112213_caad6e.jsonl (in git
 *  history up to commit 6049078). */
const LAPS: readonly Lap[] = [
  { tool: 'Find location', toolIndex: 0, ticket: 'geo_1', uses: [], result: `${PUNE_RUN.place}: ${PUNE_RUN.lat}, ${PUNE_RUN.lon}` },
  { tool: 'Get orbit', toolIndex: 1, ticket: 'tle_1', uses: [], result: `ISS orbit data, ${PUNE_RUN.tleAgeHours} h old` },
  { tool: 'Predict passes', toolIndex: 2, ticket: 'pass_1', uses: ['geo_1', 'tle_1'], result: `${PUNE_RUN.passes} passes in ${PUNE_RUN.windowHours} h` },
  { tool: 'Check weather', toolIndex: 3, ticket: 'wx_1', uses: ['pass_1'], result: `Clouds ${Math.min(...PUNE_RUN.cloudPct)}–${Math.max(...PUNE_RUN.cloudPct)}%, space weather quiet` },
  {
    tool: 'Rank passes',
    toolIndex: 4,
    ticket: 'no match',
    uses: ['pass_1', 'wx_1'],
    result: `0 of ${PUNE_RUN.passes} qualify: ${PUNE_RUN.daylight} daylight, ${PUNE_RUN.inShadow} in shadow`,
    error: true,
  },
];
const LAP_MS = 2700;
const EXIT_STEP = LAPS.length;
const HOLD_STEP = LAPS.length + 1;
const DURATIONS = [...LAPS.map(() => LAP_MS), 2200, 4600];

const C = 170; // loop centre (x = y)
const LR = 110; // loop radius
const at = (deg: number) => ({
  x: C + LR * Math.sin((deg * Math.PI) / 180),
  y: C - LR * Math.cos((deg * Math.PI) / 180),
});
const STATIONS = [
  { deg: 0, name: 'THINK', sub: 'AI decides', delay: 0 },
  { deg: 120, name: 'ACT', sub: 'Python works', delay: 1 / 3 },
  { deg: 240, name: 'READ', sub: 'result back', delay: 2 / 3 },
] as const;
const TAIL_START = at(-38);
const TAIL_END = at(0);

/** Round beads: one slot per allowed round on an inner dial, offset 15° so
 *  no slot sits under a station. Each finished round leaves a bead. */
const BEAD_R = 66;
const beadAt = (i: number) => {
  const rad = ((15 + i * (360 / PUNE_RUN.maxLoopRounds)) * Math.PI) / 180;
  return { x: C + BEAD_R * Math.sin(rad), y: C - BEAD_R * Math.cos(rad) };
};

/** Section 3 centerpiece: the think-act-read loop running the Pune
 *  question, with each result dropping a short "ticket" into a tray. */
export function AgentLoopVisual() {
  const { ref, running, reduced } = useAmbient<HTMLDivElement>();
  const step = useStepClock(DURATIONS, running, reduced, HOLD_STEP);
  const inLap = step < LAPS.length;
  const lap = inLap ? LAPS[step] : null;
  const answering = step >= EXIT_STEP;
  // Rounds are model turns: one per tool call, then one more to answer.
  const round = Math.min(step + 1, LAPS.length + 1);
  const lapStyle = { '--xp-lap-ms': `${LAP_MS}ms` } as CSSProperties;
  const actPt = at(120);
  const readPt = at(240);

  return (
    <div
      ref={ref}
      data-run={running}
      className="xp-vis space-y-3"
      style={lapStyle}
    >
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <div className="border border-line bg-void/70 p-2">
        <svg
          viewBox="0 0 400 340"
          role="img"
          aria-label={`The agent loop: think, act, read, then think again. For the Pune question it went round ${LAPS.length} times, once per tool, then left the loop to write the answer. It may go round at most ${PUNE_RUN.maxLoopRounds} times; a ring of ${PUNE_RUN.maxLoopRounds} beads fills in one bead per round used.`}
          className="block h-auto w-full"
        >
          {/* Loop track */}
          <circle cx={C} cy={C} r={LR} fill="none" stroke="var(--color-beam)" strokeOpacity="0.14" strokeWidth="10" />
          <circle cx={C} cy={C} r={LR} fill="none" stroke="var(--color-beam)" strokeOpacity="0.55" strokeDasharray="3 6" />
          {/* Direction arrows between stations */}
          {[60, 180, 300].map((d) => {
            const p = at(d);
            return (
              <g key={d} transform={`translate(${p.x} ${p.y}) rotate(${d + 90})`}>
                <path d="M -5 -5 L 3 0 L -5 5" fill="none" stroke="var(--color-beam)" strokeWidth="2" />
              </g>
            );
          })}

          {/* Exit to the answer */}
          <path
            d={`M ${C + 30} ${C - LR} C 280 ${C - LR}, 310 34, 396 34`}
            fill="none"
            stroke="var(--color-sig-final)"
            strokeOpacity={answering ? 0.25 : 0.12}
            strokeWidth="7"
            className="xp-swap"
          />
          <path
            d={`M ${C + 30} ${C - LR} C 280 ${C - LR}, 310 34, 396 34`}
            fill="none"
            stroke={answering ? 'var(--color-sig-final)' : 'var(--color-edge)'}
            strokeWidth="2"
            strokeDasharray={answering ? undefined : '3 5'}
            pathLength={100}
            className={answering ? 'xp-swap xp-draw' : 'xp-swap'}
            style={answering ? { strokeDasharray: 100 } : undefined}
          />
          <text x="392" y="24" textAnchor="end" fontSize="12" fontWeight="700" letterSpacing="1" fill={answering ? 'var(--color-sig-final-hi)' : 'var(--color-dim)'} className="xp-swap">
            ANSWER →
          </text>

          {/* The pulse, once round per lap */}
          {inLap && (
            <g key={`pulse-${step}`} className="xp-rot xp-lap" style={{ transformOrigin: `${C}px ${C}px` }}>
              <path
                d={`M ${TAIL_START.x} ${TAIL_START.y} A ${LR} ${LR} 0 0 1 ${TAIL_END.x} ${TAIL_END.y}`}
                fill="none"
                stroke="var(--color-beam)"
                strokeOpacity="0.5"
                strokeWidth="4"
                strokeLinecap="round"
              />
              <circle cx={C} cy={C - LR} r="11" fill="var(--color-beam)" fillOpacity="0.25" />
              <circle cx={C} cy={C - LR} r="5.5" fill="#fdf6e3" />
            </g>
          )}

          {/* Stations */}
          {STATIONS.map((s) => {
            const p = at(s.deg);
            const below = s.deg !== 0;
            return (
              <g key={s.name}>
                <circle cx={p.x} cy={p.y} r="31" fill="var(--color-panel)" stroke="var(--color-control)" strokeWidth="1.5" />
                {inLap && (
                  <circle
                    key={step}
                    cx={p.x}
                    cy={p.y}
                    r="35"
                    fill="none"
                    stroke={s.name === 'READ' && lap?.error ? 'var(--color-sig-warn)' : 'var(--color-beam)'}
                    strokeWidth="3"
                    opacity="0"
                    className="xp-hit"
                    style={{ animationDelay: `${s.delay * LAP_MS}ms` }}
                  />
                )}
                <text x={p.x} y={p.y + 4.5} textAnchor="middle" fontSize="13" fontWeight="700" letterSpacing="1" fill="var(--color-ink)">
                  {s.name}
                </text>
                <text
                  x={p.x}
                  y={below ? p.y + 52 : p.y - 40}
                  textAnchor="middle"
                  fontSize="11.5"
                  fill="var(--color-mute)"
                >
                  {s.sub}
                </text>
              </g>
            );
          })}

          {/* What this lap is doing */}
          {lap && (
            <g key={`labels-${step}`}>
              <text
                x={actPt.x}
                y={actPt.y + 70}
                className="xp-enter"
                style={{ animationDelay: `${LAP_MS / 3}ms` }}
                textAnchor="middle"
                fontSize="12"
                fontWeight="600"
                fill="var(--color-beam)"
              >
                {lap.tool}
              </text>
              <text
                x={readPt.x}
                y={readPt.y + 70}
                className="xp-enter"
                style={{ animationDelay: `${(2 * LAP_MS) / 3}ms` }}
                textAnchor="middle"
                fontSize="12"
                fontWeight="600"
                fill={lap.error ? 'var(--color-sig-warn)' : 'var(--color-sig-fix)'}
              >
                {lap.error ? '⚠ nothing qualifies' : lap.ticket}
              </text>
            </g>
          )}

          {/* Round beads: the loop's history. Tool rounds are beam (amber if
              nothing qualified), the answer round is violet, unused slots stay
              empty to show how far the bound was from being hit. */}
          {Array.from({ length: PUNE_RUN.maxLoopRounds }, (_, i) => {
            const p = beadAt(i);
            const toolLap = i < LAPS.length ? LAPS[i] : null;
            const isAnswer = i === LAPS.length;
            const done = toolLap ? i < step : isAnswer && answering;
            const arriving = toolLap !== null && i === step;
            const color = isAnswer
              ? 'var(--color-sig-final)'
              : toolLap?.error
                ? 'var(--color-sig-warn)'
                : 'var(--color-beam)';
            const label = toolLap
              ? `Round ${i + 1}: ${toolLap.tool}, ${toolLap.error ? 'nothing qualified' : toolLap.ticket}`
              : isAnswer
                ? `Round ${i + 1}: write the answer`
                : `Round ${i + 1}: not needed`;
            return (
              <g key={`bead-${i}`}>
                <title>{label}</title>
                <circle
                  cx={p.x}
                  cy={p.y}
                  r="7.5"
                  fill="none"
                  stroke={arriving ? 'var(--color-beam)' : 'var(--color-edge)'}
                  strokeWidth={arriving ? 1.5 : 1}
                  strokeDasharray={arriving ? undefined : '2 2.5'}
                  className="xp-swap"
                />
                {(done || arriving) && (
                  <g
                    key={arriving ? `arrive-${step}` : 'done'}
                    className={arriving || (isAnswer && step === EXIT_STEP) ? 'xp-enter' : undefined}
                    style={arriving ? { animationDelay: `${(2 / 3) * LAP_MS}ms` } : undefined}
                  >
                    <circle cx={p.x} cy={p.y} r="7.5" fill={color} />
                    <text x={p.x} y={p.y + 3} textAnchor="middle" fontSize="8.5" fontWeight="700" fill="#002b36">
                      {i + 1}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Round counter: the loop is bounded */}
          <text x={C} y={C - 16} textAnchor="middle" fontSize="11" letterSpacing="2" fill="var(--color-mute)">
            ROUND
          </text>
          <text x={C} y={C + 18} textAnchor="middle" fontSize="34" fontWeight="700" fill="var(--color-white)">
            {round}
          </text>
          <text x={C} y={C + 36} textAnchor="middle" fontSize="11" fill="var(--color-mute)">
            of {PUNE_RUN.maxLoopRounds} max
          </text>
        </svg>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 pb-0.5 font-mono text-[10.5px] text-mute">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-beam" />
            tool round
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-sig-warn" />
            nothing qualified
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-sig-final" />
            answer
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2 w-2 rounded-full border border-dashed border-edge" />
            not needed
          </span>
        </p>
      </div>

      <CodePanel
        title="backend/app/agent/loop.py"
        lines={LOOP_CODE}
        animKey={step}
        active={answering ? new Set<number>(LOOP_LINES.answer) : undefined}
        animate={(i) => {
          if (!inLap) return null;
          if ((LOOP_LINES.think as readonly number[]).includes(i)) return { className: 'xp-line-a' };
          if ((LOOP_LINES.act as readonly number[]).includes(i)) return { className: 'xp-line-b' };
          if (lap && i === LOOP_LINES.tools[lap.toolIndex]) return { className: 'xp-line-b' };
          if ((LOOP_LINES.read as readonly number[]).includes(i)) return { className: 'xp-line-c' };
          return null;
        }}
        caption={`The highlighted lines run in time with the loop, including the tool picked each round. In the Pune run the AI went round ${LAPS.length} times for tools and once more to answer; it never needed create_sky_alert.`}
      />
      </div>

      {/* Answer and ticket tray */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div
          className={`xp-swap border p-3 ${
            answering
              ? 'border-sig-final/70 bg-sig-final/10 shadow-[0_0_22px_rgba(154,158,230,0.18)]'
              : 'border-line bg-void/70'
          }`}
        >
          <div className={`xp-swap font-mono text-[11px] font-bold uppercase tracking-[0.12em] ${answering ? 'text-sig-final-hi' : 'text-dim'}`}>
            Final answer
          </div>
          <p className={`xp-swap mt-1 text-[12.5px] leading-snug ${answering ? 'text-ink' : 'text-dim'}`}>
            {answering
              ? `No visible ISS pass from ${PUNE_RUN.place} in the next 3 days: ${PUNE_RUN.daylight} passes are in daylight and ${PUNE_RUN.inShadow} are in Earth's shadow.`
              : 'Waiting until the AI has enough evidence…'}
          </p>
          {answering && (
            <p className="mt-1.5 font-mono text-[11px] text-sig-final-hi">Cites all 5 steps below ↓</p>
          )}
        </div>

        <div className="border border-line bg-void/70 p-3">
          <div className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-mute">
            Tickets the AI collected
          </div>
          <ol className="mt-2 space-y-1.5">
            {LAPS.map((l, i) => {
              const shown = i < step || reduced;
              const arriving = i === step && inLap;
              // An earlier ticket the current lap's tool was handed.
              const feeding = shown && !!lap?.uses.includes(l.ticket);
              if (!shown && !arriving) {
                return (
                  <li key={l.ticket} className="h-[30px] border border-dashed border-line/60" aria-hidden="true" />
                );
              }
              return (
                <li
                  key={l.ticket}
                  className={`xp-swap flex min-h-[30px] flex-wrap items-center gap-x-2 gap-y-0.5 border px-2 py-1 ${arriving ? 'xp-enter' : ''} ${
                    l.error
                      ? 'border-sig-warn/60 bg-sig-warn/5'
                      : feeding
                        ? 'border-beam bg-beam/10'
                        : 'border-line bg-panel'
                  } ${answering ? 'border-l-2 border-l-sig-final' : ''}`}
                  style={arriving ? { animationDelay: `${(2 / 3) * LAP_MS}ms` } : undefined}
                >
                  <span className="font-mono text-[10.5px] text-dim">{i + 1}</span>
                  <span
                    className={`shrink-0 font-mono text-[11.5px] font-semibold ${l.error ? 'text-sig-warn' : 'text-beam'}`}
                  >
                    {l.error ? '⚠' : l.ticket}
                  </span>
                  <span className="text-[12px] leading-tight text-body">{l.result}</span>
                  <span className="ml-auto shrink-0 font-mono text-[10.5px] text-dim">
                    {l.uses.length > 0 ? (
                      <>
                        used{' '}
                        {l.uses.map((u, j) => (
                          <span key={u}>
                            {j > 0 && ' + '}
                            <span className="text-beam">{u}</span>
                          </span>
                        ))}
                      </>
                    ) : (
                      'from the question'
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
          <p className="mt-2.5 text-[11.5px] leading-snug text-mute">
            The bulky data (orbit numbers, hourly forecasts) stays in Python. The
            AI only passes short tickets like <code className="font-mono text-beam">pass_1</code>{' '}
            from one tool to the next. The right column shows which earlier
            tickets each call was given; while a tool runs, those rows light up.
          </p>
        </div>
      </div>
    </div>
  );
}

const FIX_STEPS = [
  { text: `Asks for “${ISS_AMBIGUITY.query}”`, tone: 'beam' },
  { text: `⚠ ${ISS_AMBIGUITY.matches} objects match`, tone: 'warn' },
  { text: 'Hint: pick one by its number', tone: 'fix' },
  { text: `✓ ${ISS_AMBIGUITY.picked} #${ISS_AMBIGUITY.noradId}`, tone: 'ok' },
] as const;
const TONE_TEXT: Record<(typeof FIX_STEPS)[number]['tone'], string> = {
  beam: 'text-beam',
  warn: 'text-sig-warn',
  fix: 'text-sig-fix',
  ok: 'text-sig-ok',
};

/** The self-correction branch, from another recording of the Pune question.
 *  Boxes and code lines light up together on a shared 6 s cycle. */
export function SelfCorrectionStrip() {
  const { ref, running } = useAmbient<HTMLDivElement>();
  return (
    <div ref={ref} data-run={running} className="xp-vis grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)]">
      <ol className="flex flex-col gap-1.5">
        {FIX_STEPS.map((s, i) => (
          <li key={s.text} className="flex flex-col items-start gap-1.5">
            <span
              className={`xp-walk w-full border border-line bg-void/80 px-2.5 py-1.5 font-mono text-[11.5px] ${TONE_TEXT[s.tone]}`}
              style={{ animationDelay: `${i * 1.5}s` }}
            >
              {s.text}
            </span>
            {i < FIX_STEPS.length - 1 && (
              <span aria-hidden="true" className="pl-3 text-dim">↓</span>
            )}
          </li>
        ))}
      </ol>
      <CodePanel
        title="what the AI and Python exchange"
        lines={FIX_CODE}
        animate={(i) => {
          const slot = FIX_SLOTS[i];
          return slot === null || slot === undefined
            ? null
            : { className: 'xp-line-walk', style: { animationDelay: `${slot * 1.5}s` } };
        }}
      />
    </div>
  );
}
