import { useMemo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import type { TraceStep } from '../types';
import { FullReasoning } from './FullReasoning';
import { PASS_HREF_PREFIX, remarkPassLinks } from './passLinks';
import { stepHumanTitle } from './stepLook';

interface MissionResultProps {
  /** the final step of the chain (kind 'final', with an answer) */
  step: TraceStep;
  steps: TraceStep[];
  stepNumber: number;
  totalMs: number | null;
  pulsed: boolean;
  onJumpToStep: (stepId: string) => void;
  /** This run's pass IDs: mentions of them in the answer become links. */
  passIds: ReadonlySet<string>;
  /** Select a pass and bring the passes table into view. */
  onOpenPass: (passId: string) => void;
}

/** The last link of the reasoning chain: the agent's answer, styled apart
 *  from the tool steps so it is easy to find. */
export function MissionResult({
  step,
  steps,
  stepNumber,
  totalMs,
  pulsed,
  onJumpToStep,
  passIds,
  onOpenPass,
}: MissionResultProps) {
  const remarkPlugins = useMemo(() => [remarkPassLinks(passIds)], [passIds]);
  const components = useMemo<Components>(
    () => ({
      a: ({ href, title, children }) =>
        href?.startsWith(PASS_HREF_PREFIX) ? (
          <button
            type="button"
            title="Show this pass in the passes table, globe and sky map"
            onClick={() => onOpenPass(href.slice(PASS_HREF_PREFIX.length))}
            className="cursor-pointer font-mono font-bold text-beam underline decoration-beam/50 underline-offset-2 hover:text-white hover:decoration-white"
          >
            {children}
          </button>
        ) : (
          <a href={href} title={title}>
            {children}
          </a>
        ),
    }),
    [onOpenPass]
  );

  return (
    <section
      id="mission-result"
      aria-labelledby="h-result"
      className={`mb-3 min-w-0 flex-1 scroll-mt-4 md:mb-6 border border-line border-l-[3px] border-l-sig-final bg-deck px-5 py-4 ${
        pulsed ? 'step-pulse' : ''
      }`}
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3
          id="h-result"
          className="font-display text-sm font-semibold uppercase tracking-[0.14em] text-sig-final"
        >
          <span className="mr-2 font-mono text-xs text-dim">
            {String(stepNumber).padStart(2, '0')}
          </span>
          Final Answer
        </h3>
        <span className="font-mono text-xs text-mute">
          {step.stepId}
          {totalMs !== null && ` · run ${(totalMs / 1000).toFixed(1)} s`}
        </span>
      </div>

      {step.thought && (
        <p className="mb-3 text-[13px] italic leading-relaxed text-mute">
          {step.thought}
        </p>
      )}

      {step.thoughtSummary && (
        <div className="mb-3">
          <FullReasoning
            key={step.thoughtSummary}
            summary={step.thoughtSummary}
            stepId={step.stepId}
          />
        </div>
      )}

      <div className="answer-md max-w-[80ch] text-[15px] leading-7 text-ink">
        {/* LLM text: raw HTML is not rendered, and images are dropped so the
            answer cannot load remote URLs. */}
        <Markdown
          disallowedElements={['img']}
          unwrapDisallowed
          remarkPlugins={remarkPlugins}
          components={components}
        >
          {step.answer}
        </Markdown>
      </div>

      {step.evidenceRefs && step.evidenceRefs.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-line pt-3">
          <span className="lbl mr-1">Verified by steps</span>
          {step.evidenceRefs.map((ref) => {
            const idx = steps.findIndex((candidate) => candidate.stepId === ref);
            const matched = idx >= 0 ? steps[idx] : null;
            const label = matched
              ? `${String(idx + 1).padStart(2, '0')} · ${stepHumanTitle(matched)}`
              : ref;
            return (
              <button
                key={ref}
                type="button"
                title={`Jump to ${ref}${matched ? ` (${stepHumanTitle(matched)})` : ''}`}
                onClick={() => onJumpToStep(ref)}
                className="btn min-h-7 px-2"
              >
                [{label}]
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
