import { useEffect, useRef } from 'react';
import { IS_STATIC_REPLAY } from '../api';
import type { PassesArtifact, ScoreArtifact, WeatherArtifact } from '../types';
import { InfoTip } from './InfoTip';

interface PassCardsProps {
  passes: PassesArtifact | null;
  weather: WeatherArtifact | null;
  score: ScoreArtifact | null;
  status: 'idle' | 'running' | 'completed' | 'failed';
  selectedPassId: string | null;
  onSelectPass: (passId: string) => void;
}

export function PassCards({
  passes,
  weather,
  score,
  status,
  selectedPassId,
  onSelectPass,
}: PassCardsProps) {
  // Keep the selected row visible in the list's own scroll area, e.g. when
  // a pass is picked from the answer. Scrolls only the list, not the page.
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const box = listRef.current;
    const row = box?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (!box || !row) return;
    const b = box.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const head = box.firstElementChild?.getBoundingClientRect().height ?? 0;
    if (r.top < b.top + head) box.scrollTop -= b.top + head - r.top;
    else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
  }, [selectedPassId]);

  if (!passes || passes.passes.length === 0) {
    const emptyText =
      status === 'running'
        ? 'Calculating upcoming satellite passes…'
        : status === 'completed' || status === 'failed'
          ? 'No satellite passes were returned for this run.'
          : IS_STATIC_REPLAY
            ? 'Passes appear here once the replay reaches the pass prediction step.'
            : 'Run a mission or pick a quick example to calculate upcoming satellite passes.';
    return (
      <section aria-labelledby="h-passes" className="hud space-y-2 p-3.5">
        <h2 id="h-passes" className="hud-title">
          Upcoming passes
        </h2>
        <div className="border border-dashed border-edge bg-panel/60 p-4 text-sm text-mute">
          {emptyText}
        </div>
      </section>
    );
  }

  const wxByPass = new Map(
    (weather?.per_pass ?? []).map((w) => [w.pass_id, w])
  );
  const statuses = score?.pass_statuses ?? {};

  // Order qualified ranked passes first, followed by remaining passes
  const ordered = [...passes.passes].sort((a, b) => {
    const sa = statuses[a.pass_id];
    const sb = statuses[b.pass_id];
    const ra = sa?.qualified && sa.rank ? sa.rank : 999;
    const rb = sb?.qualified && sb.rank ? sb.rank : 999;
    return ra - rb;
  });

  // Shared column template so the header lines up with every row and stays
  // <= 536px inside the 540px xl aside (no sideways scroll on optical runs).
  const hasCloud = wxByPass.size > 0;
  const cols = hasCloud
    ? 'grid-cols-[4.5rem_2rem_minmax(10.5rem,1fr)_3rem_3.5rem_3rem_4rem]'
    : 'grid-cols-[4.5rem_2rem_minmax(10.5rem,1fr)_3rem_3.5rem_4rem]';
  const minW = hasCloud ? 'min-w-[33.5rem]' : 'min-w-[30.5rem]';

  return (
    <section aria-labelledby="h-passes" className="hud space-y-2 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 id="h-passes" className="hud-title">
            Upcoming passes
          </h2>
          <InfoTip label="Upcoming passes">
            Optical mode requires a dark sky, sunlit satellite, and clouds below
            your limit. Radio mode ranks passes by max elevation and duration,
            and works day or night through clouds. Scores run 0–100.
          </InfoTip>
        </div>
        {score && (
          <p className="lbl">
            {score.mode === 'radio' ? 'Radio mode' : 'Optical mode'} ·{' '}
            {score.qualifying}/{score.analysed} qualified
          </p>
        )}
      </div>
      <p className="text-sm text-mute">
        Click any pass to plot it on the globe and sky map.
      </p>
      {!score && status === 'completed' && (
        <p className="border border-sig-warn/40 bg-sig-warn/10 px-2.5 py-1.5 text-sm text-sig-warn">
          No pass ranking was produced for this run.
        </p>
      )}

      {/* Own scroll area (~6 rows) so the list never pushes the visuals down.
          It bleeds to the card edges (-mx-3.5, no side borders) so the
          536px column template still fits the 540px aside without scrolling.
          `relative` keeps the rows' sr-only text inside the scroll area; it
          would otherwise widen the whole page on phones. */}
      <div ref={listRef} className="relative -mx-3.5 max-h-[13rem] overflow-auto border-y border-line">
        <div
          aria-hidden="true"
          className={`lbl sticky top-0 z-10 grid ${cols} ${minW} gap-x-1.5 border-b border-line bg-panel px-1.5 py-1 text-2xs`}
        >
          <span>Rank</span>
          <span>Pass</span>
          <span>Peak time (local)</span>
          <span className="text-right">Elev.</span>
          <span className="text-right">Dur.</span>
          {hasCloud && <span className="text-right">Clouds</span>}
          {/* Score column is shaded top to bottom so it reads as one block */}
          <span className="-my-1 bg-beam/[0.08] px-1.5 py-1 text-right text-beam">
            Score
          </span>
        </div>
        <ul className={`${minW} divide-y divide-line`}>
          {ordered.map((p) => {
            const st = statuses[p.pass_id];
            const wx = wxByPass.get(p.pass_id);
            const isSelected = p.pass_id === selectedPassId;
            const isRejected = st && !st.qualified;
            const isBest = st?.qualified && st.rank === 1;
            const isClipped = p.clipped_start || p.clipped_end;
            const showReason = Boolean(st?.reason) && score?.mode !== 'radio';

            return (
              <li key={p.pass_id}>
                <button
                  type="button"
                  aria-pressed={isSelected}
                  title={showReason ? st?.reason : undefined}
                  onClick={() => onSelectPass(p.pass_id)}
                  className={`block w-full cursor-pointer px-1.5 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-beam ${
                    isSelected
                      ? 'bg-beam/10 shadow-[inset_2px_0_0_var(--color-beam)]'
                      : 'hover:bg-white/[0.03]'
                  }`}
                >
                  <span
                    className={`grid ${cols} items-center gap-x-1.5 font-mono text-xs`}
                  >
                    <span>
                      {isBest ? (
                        <span className="chip chip-solid-ok px-1.5 py-px text-2xs">
                          BEST
                        </span>
                      ) : st?.qualified ? (
                        <span className="font-bold text-beam">#{st.rank}</span>
                      ) : isRejected ? (
                        <span className="chip border-sig-err px-1.5 py-px text-2xs text-sig-err">
                          FILTERED
                        </span>
                      ) : (
                        <span className="chip border-edge px-1.5 py-px text-2xs text-mute">
                          {status === 'running' ? 'SCORING…' : 'UNRANKED'}
                        </span>
                      )}
                    </span>
                    <span
                      className={`font-bold ${
                        isSelected ? 'text-beam' : 'text-white'
                      }`}
                    >
                      {p.pass_id}
                    </span>
                    <span className={`whitespace-nowrap ${isRejected ? 'text-mute' : 'text-body'}`}>
                      {p.culmination_local}
                    </span>
                    <span className="whitespace-nowrap text-right text-white">
                      <span className="sr-only">max elevation </span>
                      {p.max_elevation_deg}°
                    </span>
                    <span className="whitespace-nowrap text-right text-mute">
                      {p.duration_text}
                    </span>
                    {hasCloud && (
                      <span className="whitespace-nowrap text-right text-mute">
                        {wx && wx.cloud_cover_pct !== null ? (
                          <>
                            {wx.cloud_cover_pct.toFixed(0)}%
                            <span className="sr-only"> cloud</span>
                          </>
                        ) : (
                          <>
                            <span aria-hidden="true">—</span>
                            <span className="sr-only">cloud unknown</span>
                          </>
                        )}
                      </span>
                    )}
                    <span className="relative -my-1.5 flex items-center justify-end self-stretch whitespace-nowrap bg-beam/[0.08] px-1.5 py-1.5">
                      {st?.qualified && st.score !== undefined ? (
                        <>
                          {/* bar filled to the score out of 100 */}
                          <span
                            aria-hidden="true"
                            className={`absolute inset-y-1.5 left-0 ${
                              isBest ? 'bg-sig-ok/25' : 'bg-beam/20'
                            }`}
                            style={{
                              width: `${Math.max(0, Math.min(100, st.score))}%`,
                            }}
                          />
                          <span
                            className={`relative text-sm font-bold leading-4 ${
                              isBest ? 'text-sig-ok' : 'text-white'
                            }`}
                          >
                            <span className="sr-only">score </span>
                            {st.score.toFixed(1)}
                          </span>
                        </>
                      ) : (
                        <span className="text-dim" aria-hidden="true">
                          —
                        </span>
                      )}
                    </span>
                  </span>
                  {(isClipped || (showReason && (isRejected || isSelected))) && (
                    <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-mute">
                      {isClipped && (
                        <span
                          title="Pass started or ended outside the search window"
                          className="chip border-sig-warn px-1.5 py-px text-2xs text-sig-warn"
                        >
                          CLIPPED
                        </span>
                      )}
                      {showReason && (isRejected || isSelected) && (
                        <span>{st?.reason}</span>
                      )}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
