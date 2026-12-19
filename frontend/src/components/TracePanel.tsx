import Markdown from 'react-markdown';
import type { TraceStep } from '../types';

interface TracePanelProps {
  steps: TraceStep[];
  status: 'idle' | 'running' | 'completed' | 'failed';
  iteration: number;
  maxIterations: number;
  totalMs: number | null;
  selfCorrections: number;
  model: string;
  mode: 'idle' | 'live' | 'replay';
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
  mode,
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

  return (
    <section className="space-y-3.5" aria-labelledby="h-trace">
      <div className="hud space-y-3.5 border-beam/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <h2
            id="h-trace"
            className="font-display text-xl font-bold uppercase tracking-[0.12em] text-white"
          >
            Reasoning &amp; Tool Trace
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            {mode === 'replay' && (
              <span className="chip chip-solid-warn">REPLAY</span>
            )}
            {mode === 'live' && (
              <span className="chip border-beam text-beam">
                <span className="blink" aria-hidden="true">
                  ●
                </span>
                LIVE
              </span>
            )}
            <span className="chip border-edge text-dim">ReAct JSON</span>
          </div>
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
          <div aria-hidden="true" className="flex gap-1">
            {steps.map((s, i) => {
              const look = statusLook(s.status);
              return (
                <div
                  key={s.stepId}
                  className={`min-w-0 flex-1 border-t-[3px] px-2 py-1.5 ${look.strip}`}
                >
                  <div className="font-mono text-[11px] font-bold">
                    {String(i + 1).padStart(2, '0')}
                  </div>
                  <div className="truncate font-mono text-[11px] text-body">
                    {stepTitle(s)}
                  </div>
                </div>
              );
            })}
            {status === 'running' && (
              <div className="blink min-w-0 flex-1 border-t-[3px] border-dashed border-dim px-2 py-1.5">
                <div className="font-mono text-[11px] font-bold text-dim">
                  {String(steps.length + 1).padStart(2, '0')}
                </div>
                <div className="truncate font-mono text-[11px] text-dim">
                  reasoning
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="border border-sig-err bg-sig-err/10 p-3 text-xs text-[#ffb3a8]"
        >
          <span className="font-semibold text-sig-err">Run failed:</span>{' '}
          {errorMessage}
        </div>
      )}

      <ol
        className="max-h-[960px] overflow-y-auto pr-1"
        aria-live="polite"
      >
        {steps.map((s) => {
          const isPulsed = pulsedStepId === s.stepId;
          const isFinal = s.kind === 'final';
          const look = statusLook(s.status);
          return (
            <li
              key={s.stepId}
              id={`trace-${s.stepId}`}
              className="step-in flex gap-3.5"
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
                <div className="w-0.5 flex-1 bg-line" />
              </div>

              <div
                className={`hud mb-3 min-w-0 flex-1 space-y-2.5 p-3.5 ${look.card} ${
                  isPulsed ? 'step-pulse' : ''
                }`}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <span className="lbl">{s.stepId}</span>
                  <span className="break-all font-mono text-[15px] font-bold text-white">
                    {stepTitle(s)}
                  </span>
                  <span className={`chip ${look.chip}`}>{s.status}</span>
                  {typeof s.latencyMs === 'number' && (
                    <span className="ml-auto font-mono text-xs font-medium text-mute">
                      {s.latencyMs} ms
                    </span>
                  )}
                </div>

                {(s.thought || (s.summary && !isFinal)) && (
                  <div className="grid grid-cols-1 items-baseline gap-x-3 gap-y-1.5 sm:grid-cols-[96px_minmax(0,1fr)]">
                    {s.thought && (
                      <>
                        <p className="lbl">Thought</p>
                        <p className="text-[13px] italic text-body">
                          {s.thought}
                        </p>
                      </>
                    )}
                    {s.summary && !isFinal && (
                      <>
                        <p className="lbl">Observation</p>
                        <p
                          className={`break-words font-mono text-[12.5px] font-medium leading-relaxed ${look.obs}`}
                        >
                          {s.summary}
                        </p>
                      </>
                    )}
                  </div>
                )}

                {isFinal && s.answer && (
                  <div className="space-y-2.5">
                    <div className="answer-md border-l-2 border-sig-final pl-3 text-[13px] leading-relaxed text-ink">
                      {/* LLM text: raw HTML is not rendered, and images are
                          dropped so the answer cannot load remote URLs. */}
                      <Markdown disallowedElements={['img']} unwrapDisallowed>
                        {s.answer}
                      </Markdown>
                    </div>
                    {s.evidenceRefs && s.evidenceRefs.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="lbl">Evidence</span>
                        {s.evidenceRefs.map((ref) => (
                          <button
                            key={ref}
                            type="button"
                            onClick={() => onJumpToStep(ref)}
                            className="btn min-h-7 border-beam/60 px-2 text-beam hover:bg-beam/15"
                          >
                            [{ref}]
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {s.kind === 'tool' && (
                  <details className="trace-details">
                    <summary className="font-mono text-xs text-mute hover:text-white">
                      Inspect JSON args &amp; tool result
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
    </section>
  );
}
