import type { PassesArtifact, ScoreArtifact, WeatherArtifact } from '../types';

interface PassCardsProps {
  passes: PassesArtifact | null;
  weather: WeatherArtifact | null;
  score: ScoreArtifact | null;
  selectedPassId: string | null;
  onSelectPass: (passId: string) => void;
}

export function PassCards({
  passes,
  weather,
  score,
  selectedPassId,
  onSelectPass,
}: PassCardsProps) {
  if (!passes || passes.passes.length === 0) {
    return (
      <section aria-labelledby="h-passes" className="space-y-2">
        <h2 id="h-passes" className="hud-title">
          Ranked Passes
        </h2>
        <div className="border border-dashed border-edge bg-panel/60 p-4 text-xs text-mute">
          Run a mission or select a preset to propagate upcoming satellite passes.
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

  // Shared column template so the header lines up with every row. The cloud
  // column only exists when weather was fetched (optical mode).
  const hasCloud = wxByPass.size > 0;
  const cols = hasCloud
    ? 'grid-cols-[4.5rem_2rem_minmax(10.5rem,1fr)_3rem_3.5rem_2.5rem_4.5rem]'
    : 'grid-cols-[4.5rem_2rem_minmax(10.5rem,1fr)_3rem_3.5rem_4.5rem]';

  return (
    <section aria-labelledby="h-passes" className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="h-passes" className="hud-title">
          Predicted &amp; Ranked Passes
        </h2>
        {score && (
          <p className="lbl">
            {score.mode === 'radio' ? 'Radio mode' : 'Optical mode'} ·{' '}
            {score.qualifying}/{score.analysed} qualified
          </p>
        )}
      </div>

      {/* Own scroll area (~6 rows) so the list never pushes the visuals down */}
      <div className="max-h-[13rem] overflow-auto border border-line bg-panel">
        <div
          aria-hidden="true"
          className={`lbl sticky top-0 z-10 grid ${cols} min-w-[34rem] gap-x-1.5 border-b border-line bg-panel px-2 py-1 text-[10px]`}
        >
          <span>Rank</span>
          <span>Pass</span>
          <span>Culmination (local)</span>
          <span className="text-right">Max</span>
          <span className="text-right">Dur</span>
          {hasCloud && <span className="text-right">Cloud</span>}
          {/* Score column is shaded top to bottom so it reads as one block */}
          <span className="-my-1 bg-beam/[0.08] px-2 py-1 text-right text-beam">
            Score
          </span>
        </div>
        <ul className="min-w-[34rem] divide-y divide-line">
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
                  className={`block w-full cursor-pointer px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-beam ${
                    isSelected
                      ? 'bg-beam/10 shadow-[inset_2px_0_0_var(--color-beam)]'
                      : 'hover:bg-white/[0.03]'
                  } ${isRejected ? 'opacity-70' : ''}`}
                >
                  <span
                    className={`grid ${cols} items-center gap-x-1.5 font-mono text-xs`}
                  >
                    <span>
                      {isBest ? (
                        <span className="chip chip-solid-ok px-1.5 py-px text-[10px]">
                          BEST
                        </span>
                      ) : st?.qualified ? (
                        <span className="font-bold text-beam">#{st.rank}</span>
                      ) : isRejected ? (
                        <span className="chip border-sig-err px-1.5 py-px text-[10px] text-sig-err">
                          FILTERED
                        </span>
                      ) : (
                        <span className="chip border-edge px-1.5 py-px text-[10px] text-mute">
                          UNSCORED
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
                    <span className="whitespace-nowrap text-body">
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
                    <span className="relative -my-1.5 flex items-center justify-end self-stretch whitespace-nowrap bg-beam/[0.08] px-2 py-1.5">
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
                            className={`relative text-[13px] font-bold ${
                              isBest ? 'text-sig-ok' : 'text-white'
                            }`}
                          >
                            <span className="sr-only">score </span>
                            {st.score}
                          </span>
                        </>
                      ) : (
                        <span className="text-dim" aria-hidden="true">
                          —
                        </span>
                      )}
                    </span>
                  </span>
                  {(isClipped || (isSelected && showReason)) && (
                    <span className="mt-1 flex items-center gap-2 text-xs text-mute">
                      {isClipped && (
                        <span className="chip border-sig-warn px-1.5 py-px text-[10px] text-sig-warn">
                          CLIPPED
                        </span>
                      )}
                      {isSelected && showReason && <span>{st?.reason}</span>}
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
