import Markdown from 'react-markdown';

/** Gemini's native thought summary for one agent turn, open by default.
 *  Unlike the short envelope `thought`, the API writes this from the model's
 *  own reasoning before it answered. Callers key it by the summary so a
 *  card reused for another run opens again. */
export function FullReasoning({ summary, stepId }: { summary: string; stepId: string }) {
  return (
    // The trace list is aria-live; keep screen readers from reading every
    // long summary aloud as it arrives. It stays readable on demand.
    <details open aria-live="off" className="trace-details">
      <summary className="font-mono text-xs text-reason-hi hover:text-white">
        Full reasoning (Gemini thought summary)
      </summary>
      <div
        role="region"
        aria-label={`Full reasoning for ${stepId}`}
        tabIndex={0}
        className="answer-md reasoning-md mt-2 max-h-72 overflow-auto border-l-2 border-reason bg-reason/8 px-3 py-2 text-[13px] leading-relaxed text-body"
      >
        {/* LLM text: raw HTML is not rendered and images are dropped. */}
        <Markdown disallowedElements={['img']} unwrapDisallowed>
          {summary}
        </Markdown>
      </div>
    </details>
  );
}
