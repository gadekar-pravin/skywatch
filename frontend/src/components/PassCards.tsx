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
        <h2 id="h-passes" className="text-sm font-semibold text-slate-200">
          Ranked Passes
        </h2>
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 p-4 text-xs text-slate-400">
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

  return (
    <section aria-labelledby="h-passes" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 id="h-passes" className="text-sm font-semibold text-slate-200">
          Predicted &amp; Ranked Passes ({passes.passes.length})
        </h2>
        {score && (
          <span className="text-xs text-slate-400">
            {score.mode === 'radio' ? 'Radio mode' : 'Optical mode'} ·{' '}
            {score.qualifying}/{score.analysed} qualified
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {ordered.slice(0, 6).map((p) => {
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
              className={`cursor-pointer rounded-xl border p-2.5 text-left transition ${
                isSelected
                  ? 'border-sky-400 bg-sky-950/30 ring-1 ring-sky-400/60'
                  : 'border-slate-800 bg-slate-900/70 hover:border-slate-600'
              } ${isRejected ? 'opacity-70' : ''}`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-mono text-xs font-semibold text-slate-100">
                  {p.pass_id}
                </span>
                {isBest ? (
                  <span className="rounded-full border border-emerald-400/50 bg-emerald-400/10 px-2 py-0.5 text-xs font-medium text-emerald-300">
                    BEST · {st.score}
                  </span>
                ) : st?.qualified ? (
                  <span className="rounded-full border border-sky-400/40 bg-sky-400/10 px-2 py-0.5 text-xs text-sky-300">
                    #{st.rank} · {st.score}
                  </span>
                ) : isRejected ? (
                  <span className="rounded-full border border-rose-400/40 bg-rose-400/10 px-2 py-0.5 text-xs text-rose-300">
                    FILTERED
                  </span>
                ) : (
                  <span className="rounded-full border border-slate-700 px-2 py-0.5 text-xs text-slate-400">
                    UNSCORED
                  </span>
                )}
              </div>

              <div className="mt-1 truncate text-xs text-slate-300">
                {p.culmination_local}
              </div>
              <div className="mt-0.5 font-mono text-xs text-slate-400">
                {p.max_elevation_deg}° max · {p.duration_text}
                {wx && wx.cloud_cover_pct !== null
                  ? ` · ${wx.cloud_cover_pct.toFixed(0)}% cloud`
                  : ''}
              </div>
              {st?.reason && (
                <div className="mt-1 line-clamp-1 text-xs text-slate-400">
                  {st.reason}
                </div>
              )}
              {(p.clipped_start || p.clipped_end) && (
                <span className="mt-1 inline-block rounded border border-amber-400/40 bg-amber-400/10 px-1.5 text-xs text-amber-300">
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
