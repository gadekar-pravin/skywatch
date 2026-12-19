import type { TraceStep } from '../types';
import { MissionResult } from './MissionResult';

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
}

interface StatusLook {
  /** status chip next to the tool name */
  chip: string;
  /** timeline node: shape + colour (shape differs per status, not colour alone) */
  node: string;
  /** segment in the step strip above the timeline */
  strip: string;
  /** step card border */
  card: string;
  /** observation text colour */
  obs: string;
  /** 16x16 stroke icon path */
  icon: string;
}

function statusLook(status: TraceStep['status']): StatusLook {
  switch (status) {
    case 'OK':
      return {
        chip: 'border-sig-ok text-sig-ok',
        node: 'rounded-full border-sig-ok bg-sig-ok/10 text-sig-ok',
        strip: 'border-sig-ok bg-sig-ok/10 text-sig-ok',
        card: 'border-line',
        obs: 'text-ink',
        icon: 'M3 8.5l3.2 3.2L13 4.8',
      };
    case 'SELF-CORRECTED':
      return {
        chip: 'border-sig-fix bg-sig-fix text-void',
        node: 'rounded-lg border-sig-fix bg-sig-fix/10 text-sig-fix',
        strip: 'border-sig-fix bg-sig-fix/15 text-sig-fix',
        card: 'border-sig-fix/50',
        obs: 'text-ink',
        icon: 'M3 8a5 5 0 1 0 1.6-3.7M3 2.5v3h3',
      };
    case 'ERROR':
    case 'FORMAT_ERROR':
      return {
        chip: 'border-sig-err bg-sig-err text-void',
        node: 'rounded-none border-sig-err bg-sig-err/15 text-sig-err',
        strip: 'border-sig-err bg-sig-err/15 text-sig-err',
        card: 'border-sig-err/50',
        obs: 'text-[#ffb3a8]',
        icon: 'M4 4l8 8M12 4l-8 8',
      };
    case 'FINAL':
      return {
        chip: 'border-sig-final bg-sig-final text-void',
        node: 'rounded-full border-sig-final bg-sig-final/15 text-sig-final',
        strip: 'border-sig-final bg-sig-final/15 text-sig-final',
        card: 'border-sig-final/60',
        obs: 'text-ink',
        icon: 'M4 14V2.5h8l-2 3 2 3H4',
      };
    default:
      return {
        chip: 'border-edge text-mute',
        node: 'blink rounded-full border-dashed border-beam text-beam',
        strip: 'border-dim text-dim',
        card: 'border-line',
        obs: 'text-ink',
        icon: 'M4 8h.01M8 8h.01M12 8h.01',
      };
  }
}

function errorCode(observation: unknown): string | undefined {
  if (typeof observation !== 'object' || observation === null) return undefined;
  const code = (observation as { error?: { code?: unknown } }).error?.code;
  return typeof code === 'string' ? code : undefined;
}

/** NO_QUALIFYING_PASSES is a valid "nothing matched" result, not a failure:
 *  keep the error shape and icon, but show it in amber instead of red. */
function stepLook(s: TraceStep): StatusLook {
  const look = statusLook(s.status);
  if (s.status !== 'ERROR' || errorCode(s.observation) !== 'NO_QUALIFYING_PASSES') {
    return look;
  }
  return {
    ...look,
    chip: 'border-sig-warn bg-sig-warn text-void',
    node: 'rounded-none border-sig-warn bg-sig-warn/15 text-sig-warn',
    strip: 'border-sig-warn bg-sig-warn/15 text-sig-warn',
    card: 'border-sig-warn/50',
    obs: 'text-sig-warn',
  };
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

function stepTitle(s: TraceStep): string {
  if (s.kind === 'final') return 'Final Answer';
  if (s.kind === 'format_error') return 'Format Retry';
  return s.toolName ?? '';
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
          {hasAnswer && (
            <a href="#mission-result" className="btn min-h-8 text-sig-final">
              Jump to answer ↓
            </a>
          )}
        </div>

        {status === 'idle' ? (
          <p className="font-mono text-xs text-mute" role="status">
            Ready · Select a preset or enter a mission prompt
          </p>
        ) : (
          <div role="status" className="flex flex-wrap gap-x-7 gap-y-2.5">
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
              <div className="lbl">
                Self-correction{selfCorrections === 1 ? '' : 's'}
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

        {steps.length > 0 && (
          <nav aria-label="Steps" className="flex gap-1">
            {steps.map((s, i) => {
              const look = stepLook(s);
              return (
                <a
                  key={s.stepId}
                  href={`#trace-${s.stepId}`}
                  title={`${s.stepId} · ${stepTitle(s)} · ${s.status}`}
                  className={`min-w-0 flex-1 border-t-[3px] px-2 py-1.5 hover:brightness-150 ${look.strip}`}
                >
                  <div className="font-mono text-[11px] font-bold">
                    {String(i + 1).padStart(2, '0')}
                  </div>
                  <div className="truncate font-mono text-[11px] text-body">
                    {stepTitle(s)}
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
                    <span className="break-all font-mono text-[15px] font-bold text-white">
                      {stepTitle(s)}
                    </span>
                    <span className={`chip ${look.chip}`}>{s.status}</span>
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
          className="border border-sig-err bg-sig-err/10 p-3 text-[13px] text-[#ffb3a8]"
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
