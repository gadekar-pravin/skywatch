import { IS_STATIC_REPLAY } from '../api';
import type { TraceStep } from '../types';
import { InfoTip } from './InfoTip';
import { MissionResult } from './MissionResult';
import { stepHumanTitle, stepLook, stepStatusLabel, stepTitle } from './stepLook';


interface TracePanelProps {
  steps: TraceStep[];
  status: 'idle' | 'running' | 'completed' | 'failed';
  iteration: number;
  maxIterations: number;
  totalMs: number | null;
  selfCorrections: number;
  model: string;
  errorMessage: string | null;
  pulsedStepId: string | null;
  onJumpToStep: (stepId: string) => void;
  /** 'graph' shows the full-width step graph above the page grid (rendered by
   *  App); 'steps' shows the step strip in this panel's header. */
  view: 'steps' | 'graph';
  onViewChange: (view: 'steps' | 'graph') => void;
}

const ARTIFACT_ID = /^(geo|tle|pass|wx|score|alert)_\d+$/;

/** One tool argument, artifact IDs highlighted so the data flow between
 *  steps (pass_1 made in one step, read in the next) is visible. */
function ArgValue({ value }: { value: unknown }) {
  if (typeof value === 'string' && ARTIFACT_ID.test(value)) {
    return <span className="text-beam">{value}</span>;
  }
  return <span className="text-ink">{JSON.stringify(value)}</span>;
}

export function TracePanel({
  steps,
  status,
  iteration,
  maxIterations,
  totalMs,
  selfCorrections,
  model,
  errorMessage,
  pulsedStepId,
  onJumpToStep,
  view,
  onViewChange,
}: TracePanelProps) {
  const statusTone =
    status === 'running'
      ? 'text-beam'
      : status === 'completed'
        ? 'text-sig-ok'
        : status === 'failed'
          ? 'text-sig-err'
          : 'text-mute';
  const hasAnswer = steps.some((s) => s.kind === 'final' && s.answer);

  return (
    <section className="space-y-3.5" aria-labelledby="h-trace">
      <div className="hud hud-ticks space-y-3.5 border-beam/40 p-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2
              id="h-trace"
              className="font-display text-xl font-bold uppercase tracking-[0.12em] text-white"
            >
              Agent Reasoning Chain
            </h2>
            <p className="mt-0.5 text-xs text-mute">
              Each step: the agent&apos;s thought, the tool it called with its
              arguments, and the result it got back.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {steps.length > 0 && (
              <div role="group" aria-label="Step view" className="flex">
                {(
                  [
                    ['steps', 'Steps'],
                    ['graph', 'Graph'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={view === k}
                    onClick={() => onViewChange(k)}
                    className={`btn min-h-8 ${
                      view === k ? 'border-beam bg-beam/15 text-beam' : ''
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {hasAnswer && (
              <a href="#mission-result" className="btn min-h-8 text-sig-final">
                Jump to answer ↓
              </a>
            )}
          </div>
        </div>

        {status === 'idle' ? (
          <p className="text-xs text-mute" role="status">
            {IS_STATIC_REPLAY
              ? 'Loading recorded mission…'
              : 'Waiting for a mission to start.'}
          </p>
        ) : (
          <div className="flex flex-wrap gap-x-7 gap-y-2.5">
            <div>
              <div className="lbl">Iteration</div>
              <div className="font-mono text-[22px] font-medium leading-tight text-white">
                {iteration}
                <span className="text-sm text-dim"> / {maxIterations}</span>
              </div>
            </div>
            <div>
              <div className="lbl">Step{steps.length === 1 ? '' : 's'}</div>
              <div className="font-mono text-[22px] font-medium leading-tight text-white">
                {steps.length}
              </div>
            </div>
            <div>
              <div className="lbl inline-flex items-center gap-1.5">
                <span>
                  Self-correction{selfCorrections === 1 ? '' : 's'}
                </span>
                <InfoTip label="Self-corrections">
                  Times a tool call failed and a later retry of that same tool
                  succeeded (for example, disambiguating &ldquo;ISS&rdquo; or
                  switching from an unconfigured push channel).
                </InfoTip>
              </div>
              <div
                className={`font-mono text-[22px] font-medium leading-tight ${
                  selfCorrections > 0 ? 'text-sig-fix' : 'text-white'
                }`}
              >
                {selfCorrections}
              </div>
            </div>
            {totalMs !== null && (
              <div>
                <div className="lbl">Elapsed</div>
                <div className="font-mono text-[22px] font-medium leading-tight text-white">
                  {(totalMs / 1000).toFixed(1)}
                  <span className="text-sm text-dim"> s</span>
                </div>
              </div>
            )}
            <div>
              <div className="lbl">Status</div>
              <div
                role="status"
                className={`font-mono text-sm font-bold uppercase leading-[27px] tracking-[0.1em] ${statusTone}`}
              >
                {status === 'running' && (
                  <span className="blink" aria-hidden="true">
                    ●{' '}
                  </span>
                )}
                {status}
              </div>
            </div>
            <div className="min-w-0">
              <div className="lbl">Model</div>
              <div className="truncate font-mono text-sm font-medium leading-[27px] text-body">
                {model || 'Agent'}
              </div>
            </div>
          </div>
        )}

        {steps.length > 0 && view === 'steps' && (
          <nav aria-label="Steps" className="flex gap-1">
            {steps.map((s, i) => {
              const look = stepLook(s);
              const human = stepHumanTitle(s);
              const raw = stepTitle(s);
              return (
                <a
                  key={s.stepId}
                  href={`#trace-${s.stepId}`}
                  title={`${s.stepId} · ${human}${raw && raw !== human ? ` (${raw})` : ''} · ${stepStatusLabel(s)}`}
                  className={`min-w-0 flex-1 border-t-[3px] px-2 py-1.5 hover:brightness-150 ${look.strip}`}
                >
                  <div className="font-mono text-[11px] font-bold">
                    {String(i + 1).padStart(2, '0')}
                  </div>
                  <div className="truncate font-mono text-[11px] text-body">
                    {human}
                  </div>
                </a>
              );
            })}
            {status === 'running' && (
              <div
                aria-hidden="true"
                className="blink min-w-0 flex-1 border-t-[3px] border-dashed border-dim px-2 py-1.5"
              >
                <div className="font-mono text-[11px] font-bold text-dim">
                  {String(steps.length + 1).padStart(2, '0')}
                </div>
                <div className="truncate font-mono text-[11px] text-dim">
                  reasoning
                </div>
              </div>
            )}
          </nav>
        )}
      </div>

      <ol aria-live="polite">
        {steps.map((s, i) => {
          const isPulsed = pulsedStepId === s.stepId;
          const isFinal = s.kind === 'final';
          const look = stepLook(s);
          const argEntries = Object.entries(s.args ?? {});
          // Artifacts this step produced, unless the summary already names them
          const madeIds = (s.artifactIds ?? []).filter(
            (id) => !s.summary?.includes(id)
          );
          return (
            <li
              key={s.stepId}
              id={`trace-${s.stepId}`}
              className="step-in flex scroll-mt-4 gap-3.5"
            >
              <div
                aria-hidden="true"
                className="flex w-[34px] flex-none flex-col items-center"
              >
                <div
                  className={`flex h-[34px] w-[34px] flex-none items-center justify-center border-2 ${look.node}`}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16">
                    <path
                      d={look.icon}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
                {!isFinal && <div className="w-0.5 flex-1 bg-line" />}
              </div>

              {isFinal && s.answer ? (
                <MissionResult
                  step={s}
                  steps={steps}
                  stepNumber={i + 1}
                  totalMs={totalMs}
                  pulsed={isPulsed}
                  onJumpToStep={onJumpToStep}
                />
              ) : (
                <div
                  className={`hud mb-3 min-w-0 flex-1 space-y-2.5 p-3.5 ${look.card} ${
                    isPulsed ? 'step-pulse' : ''
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="font-mono text-xs font-bold text-dim">
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <span className="break-words font-sans text-[15px] font-semibold text-white">
                      {stepHumanTitle(s)}
                    </span>
                    <span className={`chip ${look.chip}`}>
                      {stepStatusLabel(s)}
                    </span>
                    {typeof s.latencyMs === 'number' && (
                      <span className="ml-auto font-mono text-xs font-medium text-mute">
                        {s.stepId} · {s.latencyMs} ms
                      </span>
                    )}
                  </div>

                  <dl className="grid grid-cols-1 items-baseline gap-x-3 gap-y-2 sm:grid-cols-[104px_minmax(0,1fr)]">
                    {s.thought && (
                      <>
                        <dt className="lbl">Thought</dt>
                        <dd className="text-[13.5px] italic leading-relaxed text-body">
                          {s.thought}
                        </dd>
                      </>
                    )}
                    {s.kind === 'tool' && s.toolName && (
                      <>
                        <dt className="lbl">Action</dt>
                        <dd className="break-words border-l-2 border-edge bg-void/60 px-2.5 py-1.5 font-mono text-[12.5px] leading-relaxed">
                          <span className="font-bold text-white">{s.toolName}</span>
                          <span className="text-dim">(</span>
                          {argEntries.map(([k, v], j) => (
                            <span key={k} className="inline-block max-w-full">
                              <span className="text-mute">{k}</span>
                              <span className="text-dim">=</span>
                              <ArgValue value={v} />
                              {j < argEntries.length - 1 && (
                                <span className="text-dim">, </span>
                              )}
                            </span>
                          ))}
                          <span className="text-dim">)</span>
                        </dd>
                      </>
                    )}
                    {s.summary && (
                      <>
                        <dt className="lbl">Observation</dt>
                        <dd
                          className={`break-words font-mono text-[12.5px] font-medium leading-relaxed ${look.obs}`}
                        >
                          {s.summary}
                          {madeIds.length > 0 && (
                            <span className="ml-2 whitespace-nowrap text-dim">
                              → <span className="text-beam">{madeIds.join(', ')}</span>
                            </span>
                          )}
                        </dd>
                      </>
                    )}
                    {s.status === 'RUNNING' && !s.summary && (
                      <>
                        <dt className="lbl">Observation</dt>
                        <dd className="blink font-mono text-[12.5px] text-beam">
                          waiting for tool result…
                        </dd>
                      </>
                    )}
                  </dl>

                  {s.kind === 'tool' && (
                    <details className="trace-details">
                      <summary className="font-mono text-xs text-mute hover:text-white">
                        Raw JSON (arguments &amp; full tool result)
                      </summary>
                      <pre
                        role="region"
                        aria-label={`JSON details for ${s.stepId}`}
                        tabIndex={0}
                        className="mt-2 max-h-60 overflow-auto border border-line bg-void p-2.5 font-mono text-xs text-body"
                      >
                        <code>
                          {JSON.stringify(
                            {
                              tool_name: s.toolName,
                              tool_arguments: s.args ?? {},
                              tool_result: s.observation ?? null,
                            },
                            null,
                            2
                          )}
                        </code>
                      </pre>
                    </details>
                  )}
                </div>
              )}
            </li>
          );
        })}

        {status === 'running' && (
          <li className="flex gap-3.5">
            <div
              aria-hidden="true"
              className="blink h-[34px] w-[34px] flex-none rounded-full border-2 border-dashed border-beam"
            />
            <div className="min-w-0 flex-1 border border-dashed border-beam/40 px-3.5 py-2 font-mono text-[13px] font-medium text-beam">
              {model || 'Agent'} is reasoning (iteration {Math.max(1, iteration)})…
              <span className="blink" aria-hidden="true">
                ▍
              </span>
            </div>
          </li>
        )}
      </ol>

      {errorMessage && (
        <div
          role="alert"
          className="border border-sig-err bg-sig-err/10 p-3 text-[13px] text-sig-err-hi"
        >
          <span className="font-semibold text-sig-err">Run failed:</span>{' '}
          {errorMessage}
        </div>
      )}
      {status === 'completed' && !hasAnswer && !errorMessage && (
        <p className="text-[13px] text-mute">The run ended without a final answer.</p>
      )}
    </section>
  );
}
