import type {
  BareLlmResult,
  PassesArtifact,
  ScoreArtifact,
  TleArtifact,
  WeatherArtifact,
} from '../types';

interface BareLlmDiffProps {
  visible: boolean;
  bareResult: BareLlmResult | null;
  model: string;
  tle: TleArtifact | null;
  passes: PassesArtifact | null;
  weather: WeatherArtifact | null;
  score: ScoreArtifact | null;
  status: 'idle' | 'running' | 'completed' | 'failed';
}

export function BareLlmDiff({
  visible,
  bareResult,
  model,
  tle,
  passes,
  weather,
  score,
  status,
}: BareLlmDiffProps) {
  if (!visible) return null;

  const topRanked = score?.ranked[0] ?? null;
  const topPass =
    topRanked && passes
      ? passes.passes.find((p) => p.pass_id === topRanked.pass_id) ?? null
      : passes?.passes[0] ?? null;

  return (
    <section
      className="rounded-xl border border-amber-500/40 bg-slate-900/80 p-3"
      aria-labelledby="h-bare"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 id="h-bare" className="text-sm font-semibold text-amber-200">
          Bare LLM vs. SkyWatch (Tool-Grounded)
        </h3>
        <span className="font-mono text-xs text-slate-400">
          {model || 'gemini-3.8-flash'}
        </span>
      </div>

      <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {/* Bare LLM raw answer */}
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
          <div className="flex items-center justify-between gap-1 text-xs">
            <span className="font-semibold text-amber-300">
              Bare LLM (No Tools)
            </span>
            {bareResult && (
              <span className="font-mono text-slate-500">
                {bareResult.latency_ms} ms
              </span>
            )}
          </div>
          <div className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-slate-300">
            {bareResult ? (
              bareResult.status === 'ok' ? (
                bareResult.text
              ) : (
                <span className="text-rose-300">
                  Bare call error: {bareResult.error ?? 'unavailable'}
                </span>
              )
            ) : status === 'running' ? (
              <span className="text-slate-400">
                Running parallel no-tools comparison…
              </span>
            ) : (
              <span className="text-slate-500">
                Enable &ldquo;Compare bare LLM&rdquo; before starting a run.
              </span>
            )}
          </div>
        </div>

        {/* SkyWatch structured grounded summary */}
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-2.5">
          <div className="text-xs font-semibold text-emerald-300">
            SkyWatch (Verified Tools)
          </div>
          {topPass ? (
            <dl className="mt-1.5 space-y-1 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Top pass</dt>
                <dd className="font-mono text-slate-100">
                  {topPass.pass_id} · {topPass.culmination_local}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-400">Max elevation</dt>
                <dd className="font-mono text-slate-100">
                  {topPass.max_elevation_deg}° ({topPass.duration_text})
                </dd>
              </div>
              {topRanked?.cloud_cover_pct !== undefined && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-400">Cloud cover</dt>
                  <dd className="font-mono text-slate-100">
                    {topRanked.cloud_cover_pct.toFixed(0)}% (Open-Meteo)
                  </dd>
                </div>
              )}
              {topPass.doppler && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-400">Doppler shift</dt>
                  <dd className="font-mono text-slate-100">
                    {(topPass.doppler.aos_hz / 1000).toFixed(2)} →{' '}
                    {(topPass.doppler.los_hz / 1000).toFixed(2)} kHz
                  </dd>
                </div>
              )}
              {tle && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-400">TLE epoch</dt>
                  <dd className="font-mono text-slate-300">
                    {tle.epoch_utc.slice(0, 16)}Z ({tle.source})
                  </dd>
                </div>
              )}
              {weather?.kp && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-400">NOAA Kp</dt>
                  <dd className="font-mono text-slate-300">
                    {weather.kp.latest} ({weather.kp.label})
                  </dd>
                </div>
              )}
            </dl>
          ) : (
            <p className="mt-1.5 text-xs text-slate-400">
              Awaiting SGP4 &amp; weather tool results…
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
