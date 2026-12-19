import { useState } from 'react';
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
  const [showAll, setShowAll] = useState(false);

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

  const visiblePasses = showAll ? ordered : ordered.slice(0, 6);

  return (
    <section aria-labelledby="h-passes" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="h-passes" className="hud-title">
          Predicted &amp; Ranked Passes ({passes.passes.length})
        </h2>
        {ordered.length > 6 && (
          <button
            type="button"
            aria-expanded={showAll}
            onClick={() => setShowAll((prev) => !prev)}
            className="btn min-h-7 px-2"
          >
            {showAll ? 'Show top 6' : `Show all (${ordered.length})`}
          </button>
        )}
      </div>
      {score && (
        <p className="lbl">
          {score.mode === 'radio' ? 'Radio mode' : 'Optical mode'} ·{' '}
          {score.qualifying}/{score.analysed} qualified
        </p>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {visiblePasses.map((p) => {
          const st = statuses[p.pass_id];
          const wx = wxByPass.get(p.pass_id);
          const isSelected = p.pass_id === selectedPassId;
          const isRejected = st && !st.qualified;
          const isBest = st?.qualified && st.rank === 1;

          return (
            <button
              key={p.pass_id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onSelectPass(p.pass_id)}
              className={`flex cursor-pointer flex-col gap-1 border p-2.5 text-left transition-colors ${
                isSelected
                  ? 'border-beam bg-beam/10'
                  : 'border-line bg-panel hover:border-edge'
              } ${isRejected ? 'opacity-70' : ''}`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span
                  className={`font-mono text-sm font-bold ${
                    isSelected ? 'text-beam' : 'text-white'
                  }`}
                >
                  {p.pass_id}
                </span>
                {isBest ? (
                  <span className="chip chip-solid-ok px-1.5 py-px text-[10px]">
                    BEST · {st.score}
                  </span>
                ) : st?.qualified ? (
                  <span className="chip border-beam px-1.5 py-px text-[10px] text-beam">
                    #{st.rank} · {st.score}
                  </span>
                ) : isRejected ? (
                  <span className="chip border-sig-err px-1.5 py-px text-[10px] text-sig-err">
                    FILTERED
                  </span>
                ) : (
                  <span className="chip border-edge px-1.5 py-px text-[10px] text-mute">
                    UNSCORED
                  </span>
                )}
              </div>

              <div className="truncate font-mono text-xs text-body">
                {p.culmination_local}
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11.5px] text-mute">
                <span className="whitespace-nowrap">
                  <span className="text-white">{p.max_elevation_deg}°</span> max
                </span>
                <span className="whitespace-nowrap">{p.duration_text}</span>
                {wx && wx.cloud_cover_pct !== null && (
                  <span className="whitespace-nowrap">
                    {wx.cloud_cover_pct.toFixed(0)}% cloud
                  </span>
                )}
              </div>
              {st?.reason && score?.mode !== 'radio' && (
                <div className="line-clamp-1 text-xs text-mute">{st.reason}</div>
              )}
              {(p.clipped_start || p.clipped_end) && (
                <span className="chip self-start border-sig-warn px-1.5 py-px text-[10px] text-sig-warn">
                  CLIPPED
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}
