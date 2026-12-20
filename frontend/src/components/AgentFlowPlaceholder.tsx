import { IS_STATIC_REPLAY } from '../api';

/** The stages a typical pass-planning run goes through. */
const TYPICAL_STAGES = [
  'Find location',
  'Get orbit (TLE)',
  'Predict passes',
  'Rank passes',
  'Final answer',
];

/** Fills the agent flow column before a run has steps, so the page doesn't
 *  open on an empty column. Plain markup: it never loads the React Flow chunk. */
export function AgentFlowPlaceholder({ waiting = false }: { waiting?: boolean }) {
  return (
    <section aria-labelledby="h-flow-idle" className="hud border-beam/40">
      <div className="border-b border-line px-3.5 py-2 text-xs">
        <h2 id="h-flow-idle" className="hud-title text-[12px]">
          Agent Flow
        </h2>
        <p className="mt-0.5 text-mute">
          {waiting
            ? 'Press Start replay to see each step the agent takes here.'
            : IS_STATIC_REPLAY
              ? 'Loading the recorded run…'
              : 'Run a mission to see each step the agent takes here.'}
        </p>
      </div>
      <ol aria-label="Typical steps" className="flex flex-col items-center px-3.5 py-4">
        {TYPICAL_STAGES.map((stage, i) => (
          <li key={stage} className="flex flex-col items-center">
            {i > 0 && <span aria-hidden="true" className="h-5 w-px bg-edge" />}
            <span className="block w-[172px] border border-t-[3px] border-dashed border-edge px-2 py-1 font-mono text-[11px] text-dim">
              <span className="block font-bold">{String(i + 1).padStart(2, '0')}</span>
              <span className="block truncate">{stage}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
