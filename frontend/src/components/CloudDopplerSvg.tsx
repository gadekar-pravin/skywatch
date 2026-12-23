import { useEffect, useRef, useState } from 'react';
import type {
  PassesArtifact,
  PassRecord,
  ScoreArtifact,
  WeatherArtifact,
} from '../types';
import { InfoTip } from './InfoTip';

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
  // Open by default, so the hourly cloud cover (and any Doppler curve) is
  // visible without a click; Hide collapses it.
  const [expanded, setExpanded] = useState(true);

  // One viewBox unit is one pixel, so the 12px labels stay 12px at any width.
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [W, setW] = useState(440);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      if (width > 0) setW(Math.max(260, width)); // 0 while the chart is hidden
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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
  const hasCloud = hourly.length > 0;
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
  const cloudSvgH = 184;
  const topY = 38;
  const botY = 160;
  const cloudH = botY - topY;

  // Doppler curve points
  const curve = selectedPass?.doppler?.curve ?? [];
  const hasDoppler = curve.length >= 2 && Boolean(selectedPass?.doppler);
  const maxAbsKhz =
    curve.length > 0
      ? Math.max(
          0.5,
          ...curve.map((pt) => Math.abs(pt.doppler_hz) / 1000)
        )
      : 1;
  // On a narrow card the three labels under the curve take two lines
  const dopNarrow = W < 420;
  const dopSvgH = dopNarrow ? 184 : 168;
  const dopMidY = 86;
  const dopAmp = 54;

  const dopPoints = curve
    .map((pt, idx) => {
      const u = curve.length > 1 ? idx / (curve.length - 1) : 0.5;
      const x = L + 6 + (plotW - 12) * u;
      const y = dopMidY - (pt.doppler_hz / 1000 / maxAbsKhz) * dopAmp;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const panelTitle =
    hasCloud && !hasDoppler
      ? 'Hourly cloud cover'
      : hasDoppler && !hasCloud
        ? 'RF Doppler shift'
        : 'Cloud cover & RF Doppler';

  return (
    <section className="hud p-3.5" aria-labelledby="h-chart">
      <div
        className={`flex items-center justify-between gap-2 ${expanded ? 'mb-2' : ''}`}
      >
        <div className="flex items-center gap-1.5">
          <h2 id="h-chart" className="hud-title">
            {panelTitle}
          </h2>
          <InfoTip label="Cloud cover and RF Doppler">
            Hourly cloud cover across the search window (shown in UTC; pass
            table times are local) and radio frequency shift (Doppler) when a
            downlink frequency is requested.
          </InfoTip>
        </div>
        <div className="flex items-center gap-2">
          {selectedPass?.downlink_mhz ? (
            <span className="font-mono text-xs font-medium text-sig-final">
              {selectedPass.downlink_mhz} MHz
            </span>
          ) : hasCloud ? (
            <span className="lbl">Open-Meteo UTC</span>
          ) : null}
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls="cloud-doppler-body"
            aria-label={`${expanded ? 'Hide' : 'Show'} ${panelTitle.toLowerCase()} chart`}
            onClick={() => setExpanded((prev) => !prev)}
            className="btn min-h-7 px-2"
          >
            {expanded ? 'Hide' : 'Show'}
          </button>
        </div>
      </div>

      <div ref={bodyRef} id="cloud-doppler-body" hidden={!expanded} className="space-y-3">
        {hasCloud && (
          <svg
            viewBox={`0 0 ${W} ${cloudSvgH}`}
            className="h-auto w-full font-mono"
            role="img"
            aria-label="Hourly cloud cover percentage bar chart in UTC with pass culmination markers"
          >
            <text x={L} y={14} fontSize="12" fill="var(--color-mute)">
              Cloud cover % · hourly (UTC)
            </text>
            {[0, 50, 100].map((v) => {
              const y = botY - (cloudH * v) / 100;
              return (
                <g key={v}>
                  <line
                    x1={L}
                    y1={y}
                    x2={W - Rm}
                    y2={y}
                    stroke="var(--color-edge)"
                    strokeWidth="1"
                  />
                  <text
                    x={L - 5}
                    y={y + 4}
                    textAnchor="end"
                    fontSize="12"
                    fill="var(--color-mute)"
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
                selectedPass.culmination_utc.slice(0, 13) + ':00Z' ===
                  h.time_utc;
              const bh = (cloudH * h.cloud_cover_pct) / 100;
              return (
                <rect
                  key={h.time_utc}
                  x={L + i * bw + 0.5}
                  y={botY - bh}
                  width={Math.max(1.5, bw - 1)}
                  height={bh}
                  fill={isSel ? 'var(--color-beam)' : 'var(--color-control)'}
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
                    stroke="var(--color-sig-warn)"
                    strokeWidth="1.2"
                    strokeDasharray="4 3"
                  />
                  <text
                    x={W - Rm}
                    y={ly - 4}
                    textAnchor="end"
                    fontSize="12"
                    fill="var(--color-sig-warn)"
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
                    stroke={isSel ? 'var(--color-beam)' : 'var(--color-mute)'}
                    strokeWidth={isSel ? 2 : 1}
                    opacity={isSel ? 1 : 0.45}
                  />
                  {isSel && (
                    <text
                      x={x}
                      y={topY - 9}
                      textAnchor="middle"
                      fontSize="12"
                      fill="var(--color-beam)"
                    >
                      {m.passId}
                    </text>
                  )}
                </g>
              );
            })}

            <text x={L} y={botY + 15} fontSize="12" fill="var(--color-mute)">
              {hourly[0].time_utc.slice(5, 16).replace('T', ' ')}
            </text>
            <text
              x={W - Rm}
              y={botY + 15}
              textAnchor="end"
              fontSize="12"
              fill="var(--color-mute)"
            >
              {hourly[hourly.length - 1].time_utc.slice(5, 16).replace('T', ' ')}
            </text>
          </svg>
        )}

        {hasDoppler && selectedPass?.doppler && (
          <svg
            viewBox={`0 0 ${W} ${dopSvgH}`}
            className="h-auto w-full font-mono"
            role="img"
            aria-label={`RF Doppler shift curve for ${selectedPass.pass_id} from pass start to end`}
          >
            <text x={L} y={16} fontSize="12" fill="var(--color-mute)">
              RF Doppler shift (kHz) · {selectedPass.pass_id}
            </text>
            <line
              x1={L}
              y1={dopMidY}
              x2={W - Rm}
              y2={dopMidY}
              stroke="var(--color-control)"
              strokeWidth="1"
            />
            <line
              x1={L + plotW / 2}
              y1={dopMidY - dopAmp}
              x2={L + plotW / 2}
              y2={dopMidY + dopAmp}
              stroke="var(--color-edge)"
              strokeDasharray="3 3"
            />
            <polyline
              points={dopPoints}
              fill="none"
              stroke="var(--color-sig-final)"
              strokeWidth="2.8"
            />
            <text
              x={L - 5}
              y={dopMidY - dopAmp + 4}
              textAnchor="end"
              fontSize="12"
              fill="var(--color-mute)"
            >
              +{maxAbsKhz.toFixed(1)}
            </text>
            <text
              x={L - 5}
              y={dopMidY + 4}
              textAnchor="end"
              fontSize="12"
              fill="var(--color-mute)"
            >
              0
            </text>
            <text
              x={L - 5}
              y={dopMidY + dopAmp + 4}
              textAnchor="end"
              fontSize="12"
              fill="var(--color-mute)"
            >
              -{maxAbsKhz.toFixed(1)}
            </text>
            <text x={L + 6} y={dopSvgH - 6} fontSize="12" fill="var(--color-mute)">
              Start {(selectedPass.doppler.aos_hz / 1000).toFixed(2)} kHz
            </text>
            <text
              x={L + plotW / 2}
              y={dopSvgH - (dopNarrow ? 22 : 6)}
              textAnchor="middle"
              fontSize="12"
              fill="var(--color-sig-final-hi)"
            >
              Closest {(selectedPass.doppler.closest_approach_hz / 1000).toFixed(2)} kHz
            </text>
            <text
              x={W - Rm - 6}
              y={dopSvgH - 6}
              textAnchor="end"
              fontSize="12"
              fill="var(--color-mute)"
            >
              End {(selectedPass.doppler.los_hz / 1000).toFixed(2)} kHz
            </text>
          </svg>
        )}

        {!hasCloud && !hasDoppler && (
          <p className="py-3 text-center text-sm text-mute">
            Cloud forecast not loaded for this run, and no radio downlink
            frequency was requested.
          </p>
        )}
      </div>
    </section>
  );
}
