import { IS_STATIC_REPLAY } from '../api';
import type {
  BareLlmResult,
  PassesArtifact,
  ScoreArtifact,
  TleArtifact,
  WeatherArtifact,
} from '../types';

interface BareLlmDiffProps {
  /** Whether the run being shown asked for the no-tools comparison */
  compareBareLlm: boolean;
  mode: 'idle' | 'live' | 'replay';
  bareResult: BareLlmResult | null;
  model: string;
  tle: TleArtifact | null;
  passes: PassesArtifact | null;
  weather: WeatherArtifact | null;
  score: ScoreArtifact | null;
  status: 'idle' | 'running' | 'completed' | 'failed';
}

export function BareLlmDiff({
  compareBareLlm,
  mode,
  bareResult,
  model,
  tle,
  passes,
  weather,
  score,
  status,
}: BareLlmDiffProps) {
  const topRanked = score?.ranked[0] ?? null;
  const topPass =
    topRanked && passes
      ? passes.passes.find((p) => p.pass_id === topRanked.pass_id) ?? null
      : null;

  return (
    <section
      className="hud step-in border-sig-warn/50 p-3.5"
      aria-labelledby="h-bare"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="h-bare" className="hud-title text-sig-warn">
          Same Question: Without Tools vs. With Tools
        </h3>
        <span className="font-mono text-xs text-mute">
          {model || 'gemini-3.8-flash'}
        </span>
      </div>
      <p className="mt-1 text-xs text-mute">
        Compare the same AI answering without orbit or weather tools against
        SkyWatch&apos;s top-ranked pass from tool results.
      </p>

      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
        {/* Bare LLM raw answer */}
        <div className="border border-dashed border-sig-warn/50 bg-well p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="chip border-sig-warn text-sig-warn">
              AI Without Tools
            </span>
            {bareResult && (
              <span className="font-mono text-xs text-mute">
                {bareResult.latency_ms} ms
              </span>
            )}
          </div>
          <div className="mt-2.5 max-h-64 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-body">
            {bareResult ? (
              bareResult.status === 'ok' ? (
                bareResult.text
              ) : (
                <span className="text-sig-err">
                  Bare call error: {bareResult.error ?? 'unavailable'}
                </span>
              )
            ) : status === 'running' && compareBareLlm ? (
              <span className="text-mute">
                {mode === 'replay'
                  ? 'The recorded no-tools answer appears when the replay reaches it'
                  : 'Running parallel no-tools comparison'}
                <span className="blink" aria-hidden="true">
                  ▍
                </span>
              </span>
            ) : status === 'idle' ? (
              <span className="text-dim">
                {IS_STATIC_REPLAY
                  ? 'Start a replay to see the same question answered without tools.'
                  : 'Run a mission to see the same question answered without tools.'}
              </span>
            ) : (
              <span className="text-dim">
                {compareBareLlm
                  ? 'No no-tools answer was recorded for this run.'
                  : 'This run was recorded without the no-tools comparison.'}
              </span>
            )}
          </div>
        </div>

        {/* SkyWatch structured grounded summary */}
        <div className="border border-sig-ok/50 bg-sig-ok/5 p-3">
          <span className="chip chip-solid-ok">
            {mode === 'replay' || IS_STATIC_REPLAY
              ? 'SkyWatch (Recorded Tools)'
              : 'SkyWatch (Live Tools)'}
          </span>
          {topPass ? (
            <dl className="mt-2.5 space-y-1.5 text-xs">
              <div className="flex justify-between gap-3">
                <dt className="text-mute">Top pass</dt>
                <dd className="text-right font-mono text-ink">
                  {topPass.pass_id} · {topPass.culmination_local}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-mute">Max elevation</dt>
                <dd className="text-right font-mono text-ink">
                  {topPass.max_elevation_deg}° ({topPass.duration_text})
                </dd>
              </div>
              {topRanked?.cloud_cover_pct !== undefined && (
                <div className="flex justify-between gap-3">
                  <dt className="text-mute">Cloud cover</dt>
                  <dd className="text-right font-mono text-ink">
                    {topRanked.cloud_cover_pct.toFixed(0)}% (Open-Meteo)
                  </dd>
                </div>
              )}
              {topPass.doppler && (
                <div className="flex justify-between gap-3">
                  <dt className="text-mute">Doppler shift</dt>
                  <dd className="text-right font-mono text-ink">
                    {(topPass.doppler.aos_hz / 1000).toFixed(2)} →{' '}
                    {(topPass.doppler.los_hz / 1000).toFixed(2)} kHz
                  </dd>
                </div>
              )}
              {tle && (
                <div className="flex justify-between gap-3">
                  <dt className="text-mute">TLE epoch</dt>
                  <dd className="text-right font-mono text-body">
                    {tle.epoch_utc.slice(0, 16)}Z ({tle.source})
                  </dd>
                </div>
              )}
              {weather?.kp && (
                <div className="flex justify-between gap-3">
                  <dt className="text-mute">Space Weather (Kp)</dt>
                  <dd className="text-right font-mono text-body">
                    {weather.kp.latest} ({weather.kp.label})
                  </dd>
                </div>
              )}
            </dl>
          ) : (
            <div className="mt-2.5 space-y-2 text-xs text-mute">
              <p>
                {status === 'idle'
                  ? 'SkyWatch’s top-ranked pass appears here once a run has ranked one.'
                  : status === 'running'
                  ? 'Waiting for orbit, weather, and ranking tool results…'
                  : passes && passes.passes.length > 0
                    ? `${passes.passes.length} pass${passes.passes.length === 1 ? '' : 'es'} predicted, but none were ranked as a winner under the requested constraints.`
                    : 'No ranked satellite pass was produced for this run.'}
              </p>
              {(tle || weather?.kp) && (
                <dl className="space-y-1 border-t border-line/60 pt-2">
                  {tle && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-mute">TLE epoch</dt>
                      <dd className="text-right font-mono text-body">
                        {tle.epoch_utc.slice(0, 16)}Z ({tle.source})
                      </dd>
                    </div>
                  )}
                  {weather?.kp && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-mute">Space Weather (Kp)</dt>
                      <dd className="text-right font-mono text-body">
                        {weather.kp.latest} ({weather.kp.label})
                      </dd>
                    </div>
                  )}
                </dl>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
