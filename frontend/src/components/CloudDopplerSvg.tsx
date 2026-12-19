import { useState } from 'react';
import type { PassesArtifact, PassRecord, ScoreArtifact, WeatherArtifact } from '../types';

interface CloudDopplerSvgProps {
  passes: PassesArtifact | null;
  selectedPass: PassRecord | null;
  weather: WeatherArtifact | null;
  score: ScoreArtifact | null;
}

export function CloudDopplerSvg({
  passes,
  selectedPass,
  weather,
  score,
}: CloudDopplerSvgProps) {
  // Collapsed by default: it is the least-used instrument while picking a pass.
  const [expanded, setExpanded] = useState(false);
  const W = 440;
  const H = 264;
  const L = 40;
  const Rm = 12;
  const plotW = W - L - Rm;

  // Filter hourly cloud bars to the actual prediction window [window_start_utc, window_end_utc]
  const rawHourly = weather?.hourly_series ?? [];
  const startHourKey = passes?.window_start_utc
    ? passes.window_start_utc.slice(0, 13) + ':00Z'
    : null;
  const endHourKey = passes?.window_end_utc
    ? passes.window_end_utc.slice(0, 13) + ':00Z'
    : null;
  const windowed =
    startHourKey && endHourKey
      ? rawHourly.filter(
          (h) => h.time_utc >= startHourKey && h.time_utc <= endHourKey
        )
      : rawHourly;
  const hourly = windowed.length > 0 ? windowed : rawHourly;
  const cloudLimit = score?.constraints.max_cloud_pct ?? 35;

  // Map pass culmination hour index into hourly array
  const hourIndex = new Map<string, number>();
  hourly.forEach((h, i) => hourIndex.set(h.time_utc, i));

  const passMarkers = (passes?.passes ?? [])
    .map((p) => {
      const hourKey = p.culmination_utc.slice(0, 13) + ':00Z';
      const idx = hourIndex.get(hourKey);
      return idx !== undefined ? { passId: p.pass_id, idx } : null;
    })
    .filter((x): x is { passId: string; idx: number } => x !== null);

  const bw = hourly.length > 0 ? plotW / hourly.length : 6;
  const topY = 38;
  const botY = 114;
  const cloudH = botY - topY;

  // Doppler curve points
  const curve = selectedPass?.doppler?.curve ?? [];
  const maxAbsKhz =
    curve.length > 0
      ? Math.max(
          0.5,
          ...curve.map((pt) => Math.abs(pt.doppler_hz) / 1000)
        )
      : 1;
  const dopMidY = 204;
  const dopAmp = 34;

  const dopPoints = curve
    .map((pt, idx) => {
      const u = curve.length > 1 ? idx / (curve.length - 1) : 0.5;
      const x = L + 6 + (plotW - 12) * u;
      const y = dopMidY - (pt.doppler_hz / 1000 / maxAbsKhz) * dopAmp;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <section
      className="hud p-3.5"
      aria-labelledby="h-chart"
    >
      <div
        className={`flex items-center justify-between gap-2 ${expanded ? 'mb-2' : ''}`}
      >
        <h2 id="h-chart" className="hud-title">
          Cloud Cover &amp; RF Doppler
        </h2>
        <div className="flex items-center gap-2">
          {selectedPass?.downlink_mhz ? (
            <span className="font-mono text-xs font-medium text-sig-final">
              {selectedPass.downlink_mhz} MHz
            </span>
          ) : (
            <span className="lbl">Open-Meteo UTC</span>
          )}
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls="cloud-doppler-body"
            aria-label={`${expanded ? 'Hide' : 'Show'} cloud cover and Doppler chart`}
            onClick={() => setExpanded((prev) => !prev)}
            className="btn min-h-7 px-2"
          >
            {expanded ? 'Hide' : 'Show'}
          </button>
        </div>
      </div>

      <div id="cloud-doppler-body" hidden={!expanded}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full font-mono"
          role="img"
          aria-label="Hourly cloud cover percentage bar chart with pass markers and RF Doppler shift curve for the selected pass"
        >
          {/* Top panel: Cloud cover */}
          <text x={L} y={14} fontSize="12" fill="#93a4b5">
            Cloud cover % · hourly (UTC)
          </text>
          {hourly.length > 0 ? (
            <g>
              {[0, 50, 100].map((v) => {
                const y = botY - (cloudH * v) / 100;
                return (
                  <g key={v}>
                    <line
                      x1={L}
                      y1={y}
                      x2={W - Rm}
                      y2={y}
                      stroke="#2a3b4d"
                      strokeWidth="1"
                    />
                    <text
                      x={L - 5}
                      y={y + 4}
                      textAnchor="end"
                      fontSize="12"
                      fill="#93a4b5"
                    >
                      {v}
                    </text>
                  </g>
                );
              })}

              {hourly.map((h, i) => {
                if (h.cloud_cover_pct === null) return null;
                const isSel =
                  selectedPass &&
                  selectedPass.culmination_utc.slice(0, 13) + ':00Z' === h.time_utc;
                const bh = (cloudH * h.cloud_cover_pct) / 100;
                return (
                  <rect
                    key={h.time_utc}
                    x={L + i * bw + 0.5}
                    y={botY - bh}
                    width={Math.max(1.5, bw - 1)}
                    height={bh}
                    fill={isSel ? '#5ad7ff' : '#3a5068'}
                    opacity={isSel ? 1 : 0.85}
                  />
                );
              })}

              {/* Cloud limit line */}
              {(() => {
                const ly = botY - (cloudH * cloudLimit) / 100;
                return (
                  <g>
                    <line
                      x1={L}
                      y1={ly}
                      x2={W - Rm}
                      y2={ly}
                      stroke="#ffb547"
                      strokeWidth="1.2"
                      strokeDasharray="4 3"
                    />
                    <text
                      x={W - Rm}
                      y={ly - 4}
                      textAnchor="end"
                      fontSize="12"
                      fill="#ffb547"
                    >
                      limit {cloudLimit}%
                    </text>
                  </g>
                );
              })()}

              {/* Pass culmination vertical markers */}
              {passMarkers.map((m) => {
                const x = L + (m.idx + 0.5) * bw;
                const isSel = selectedPass?.pass_id === m.passId;
                return (
                  <g key={m.passId}>
                    <line
                      x1={x}
                      y1={topY - 6}
                      x2={x}
                      y2={botY}
                      stroke={isSel ? '#5ad7ff' : '#93a4b5'}
                      strokeWidth={isSel ? 2 : 1}
                      opacity={isSel ? 1 : 0.45}
                    />
                    {isSel && (
                      <text
                        x={x}
                        y={topY - 9}
                        textAnchor="middle"
                        fontSize="12"
                        fill="#5ad7ff"
                      >
                        {m.passId}
                      </text>
                    )}
                  </g>
                );
              })}

              <text x={L} y={botY + 15} fontSize="12" fill="#93a4b5">
                {hourly[0].time_utc.slice(5, 16).replace('T', ' ')}
              </text>
              <text x={W - Rm} y={botY + 15} textAnchor="end" fontSize="12" fill="#93a4b5">
                {hourly[hourly.length - 1].time_utc.slice(5, 16).replace('T', ' ')}
              </text>
            </g>
          ) : (
            <text
              x={W / 2}
              y={76}
              textAnchor="middle"
              fontSize="12"
              fill="#8496a9"
            >
              {passes
                ? 'Weather not fetched (radio mode or awaiting tool)'
                : 'Awaiting get_sky_weather_and_space_weather'}
            </text>
          )}

          {/* Bottom panel: Doppler shift */}
          <text x={L} y={156} fontSize="12" fill="#93a4b5">
            RF Doppler shift (kHz) · selected pass
          </text>
          {curve.length >= 2 && selectedPass?.doppler ? (
            <g>
              <line
                x1={L}
                y1={dopMidY}
                x2={W - Rm}
                y2={dopMidY}
                stroke="#526a81"
                strokeWidth="1"
              />
              <line
                x1={L + plotW / 2}
                y1={dopMidY - dopAmp}
                x2={L + plotW / 2}
                y2={dopMidY + dopAmp}
                stroke="#2a3b4d"
                strokeDasharray="3 3"
              />
              <polyline
                points={dopPoints}
                fill="none"
                stroke="#c59bff"
                strokeWidth="2.8"
              />
              <text
                x={L - 5}
                y={dopMidY - dopAmp + 4}
                textAnchor="end"
                fontSize="12"
                fill="#93a4b5"
              >
                +{maxAbsKhz.toFixed(1)}
              </text>
              <text
                x={L - 5}
                y={dopMidY + 4}
                textAnchor="end"
                fontSize="12"
                fill="#93a4b5"
              >
                0
              </text>
              <text
                x={L - 5}
                y={dopMidY + dopAmp + 4}
                textAnchor="end"
                fontSize="12"
                fill="#93a4b5"
              >
                -{maxAbsKhz.toFixed(1)}
              </text>
              <text x={L + 6} y={H - 6} fontSize="12" fill="#93a4b5">
                AOS {(selectedPass.doppler.aos_hz / 1000).toFixed(2)} kHz
              </text>
              <text
                x={L + plotW / 2}
                y={H - 6}
                textAnchor="middle"
                fontSize="12"
                fill="#e2d0ff"
              >
                CA {(selectedPass.doppler.closest_approach_hz / 1000).toFixed(2)} kHz
              </text>
              <text x={W - Rm - 6} y={H - 6} textAnchor="end" fontSize="12" fill="#93a4b5">
                LOS {(selectedPass.doppler.los_hz / 1000).toFixed(2)} kHz
              </text>
            </g>
          ) : (
            <text
              x={W / 2}
              y={204}
              textAnchor="middle"
              fontSize="12"
              fill="#8496a9"
            >
              {selectedPass
                ? 'No downlink_mhz requested for this pass'
                : 'Awaiting predict_satellite_passes'}
            </text>
          )}
        </svg>
      </div>
    </section>
  );
}
