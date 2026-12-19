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

function statusPillClasses(status: TraceStep['status']): string {
  switch (status) {
    case 'OK':
      return 'border-emerald-400/50 bg-emerald-400/10 text-emerald-300';
    case 'SELF-CORRECTED':
      return 'border-sky-400/60 bg-sky-400/15 text-sky-200';
    case 'ERROR':
    case 'FORMAT_ERROR':
      return 'border-amber-400/60 bg-amber-400/15 text-amber-300';
    case 'FINAL':
      return 'border-fuchsia-400/60 bg-fuchsia-400/15 text-fuchsia-200';
    default:
      return 'border-slate-600 bg-slate-800 text-slate-300';
  }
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
  return (
    <section className="space-y-3" aria-labelledby="h-trace">
      <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
        <div className="flex items-center justify-between gap-2">
          <h2 id="h-trace" className="text-sm font-semibold text-slate-100">
            Reasoning &amp; Tool Trace
          </h2>
          <div className="flex items-center gap-1.5">
            {mode === 'replay' && (
              <span className="rounded-full border border-amber-400/60 bg-amber-400/15 px-2 py-0.5 text-xs font-medium text-amber-200">
                REPLAY
              </span>
            )}
            <span className="rounded-full border border-slate-700 px-2 py-0.5 font-mono text-xs text-slate-300">
              ReAct JSON
            </span>
          </div>
        </div>
        <p className="mt-1 font-mono text-xs text-slate-400" role="status">
          {status === 'idle'
            ? 'Ready · Select a preset or enter a mission prompt'
            : `Iter ${iteration}/${maxIterations} · ${steps.length} step${steps.length === 1 ? '' : 's'} · ${selfCorrections} self-correction${selfCorrections === 1 ? '' : 's'}${totalMs !== null ? ` · ${(totalMs / 1000).toFixed(1)}s` : ''} · ${status}`}
        </p>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/50 bg-rose-950/40 p-3 text-xs text-rose-200"
        >
          <span className="font-semibold">Run failed:</span> {errorMessage}
        </div>
      )}

      <ol
        className="max-h-[960px] space-y-3 overflow-y-auto pr-1"
        aria-live="polite"
      >
        {steps.map((s) => {
          const isPulsed = pulsedStepId === s.stepId;
          const isFinal = s.kind === 'final';
          return (
            <li
              key={s.stepId}
              id={`trace-${s.stepId}`}
              className={`rounded-xl border p-3 ${
                isFinal
                  ? 'border-fuchsia-500/50 bg-slate-900/90'
                  : 'border-slate-800 bg-slate-900/70'
              } ${isPulsed ? 'step-pulse' : ''}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-slate-700 px-2 py-0.5 font-mono text-xs text-slate-300">
                  {s.stepId}
                </span>
                <span className="font-mono text-xs font-semibold text-slate-100">
                  {isFinal
                    ? 'Final Answer'
                    : s.kind === 'format_error'
                      ? 'Format Retry'
                      : s.toolName}
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-xs font-medium ${statusPillClasses(s.status)}`}
                >
                  {s.status}
                </span>
                {typeof s.latencyMs === 'number' && (
                  <span className="ml-auto font-mono text-xs text-slate-400">
                    {s.latencyMs} ms
                  </span>
                )}
              </div>

              {s.thought && (
                <div className="mt-2">
                  <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
                    Thought
                  </p>
                  <p className="mt-0.5 border-l-2 border-sky-400/80 pl-2.5 text-xs italic text-slate-300">
                    {s.thought}
                  </p>
                </div>
              )}

              {s.summary && !isFinal && (
                <p className="mt-2 text-xs text-slate-200">{s.summary}</p>
              )}

              {isFinal && s.answer && (
                <div className="mt-2 space-y-2">
                  <div className="whitespace-pre-wrap text-xs leading-relaxed text-slate-100">
                    {s.answer}
                  </div>
                  {s.evidenceRefs && s.evidenceRefs.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-xs text-slate-400">Evidence:</span>
                      {s.evidenceRefs.map((ref) => (
                        <button
                          key={ref}
                          type="button"
                          onClick={() => onJumpToStep(ref)}
                          className="cursor-pointer rounded-full border border-sky-400/50 bg-sky-400/10 px-2 py-0.5 font-mono text-xs text-sky-200 hover:bg-sky-400/20"
                        >
                          [{ref}]
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {s.kind === 'tool' && (
                <details className="trace-details mt-2.5">
                  <summary className="text-xs text-slate-400 hover:text-slate-200">
                    Inspect JSON args &amp; tool result
                  </summary>
                  <pre
                    role="region"
                    aria-label={`JSON details for ${s.stepId}`}
                    tabIndex={0}
                    className="mt-2 max-h-60 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-xs text-slate-300"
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
            </li>
          );
        })}

        {status === 'running' && (
          <li className="rounded-xl border border-slate-800/80 bg-slate-900/40 p-3 text-xs text-sky-300">
            {model || 'Agent'} is reasoning (iteration {Math.max(1, iteration)})…
          </li>
        )}
      </ol>
    </section>
  );
}
