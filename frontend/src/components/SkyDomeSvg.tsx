import type { PassRecord, SkySample } from '../types';

interface SkyDomeSvgProps {
  selectedPass: PassRecord | null;
}

const DEG = Math.PI / 180;

function polarXY(azDeg: number, elDeg: number, cx: number, cy: number, R: number) {
  const r = R * (1 - Math.max(0, Math.min(90, elDeg)) / 90);
  // Looking UP at sky: North at top, East at left (minus sin(az))
  return {
    x: cx - r * Math.sin(azDeg * DEG),
    y: cy - r * Math.cos(azDeg * DEG),
  };
}

function splitSunlitSegments(
  samples: SkySample[]
): Array<{ sunlit: boolean; points: SkySample[] }> {
  if (samples.length < 2) return [];
  const segs: Array<{ sunlit: boolean; points: SkySample[] }> = [];
  let curr: { sunlit: boolean; points: SkySample[] } = {
    sunlit: samples[0].sunlit,
    points: [samples[0]],
  };
  for (let i = 1; i < samples.length; i++) {
    const s = samples[i];
    if (s.sunlit === curr.sunlit) {
      curr.points.push(s);
    } else {
      curr.points.push(s);
      segs.push(curr);
      curr = { sunlit: s.sunlit, points: [s] };
    }
  }
  if (curr.points.length >= 2) segs.push(curr);
  return segs;
}

export function SkyDomeSvg({ selectedPass }: SkyDomeSvgProps) {
  const size = 280;
  const cx = size / 2;
  const cy = size / 2;
  const R = size / 2 - 28;
  const rings = [0, 30, 60];

  const samples = selectedPass?.sky_samples ?? [];
  const segs = splitSunlitSegments(samples);
  const aosPt = samples.length > 0 ? samples[0] : null;
  const losPt = samples.length > 0 ? samples[samples.length - 1] : null;
  const culmXY = selectedPass
    ? polarXY(
        selectedPass.culmination_azimuth_deg,
        selectedPass.max_elevation_deg,
        cx,
        cy,
        R
      )
    : null;

  return (
    <section
      className="rounded-xl border border-slate-800 bg-slate-900/70 p-3"
      aria-labelledby="h-skydome"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="h-skydome" className="text-sm font-semibold text-slate-100">
          Sky Dome (Looking Up)
        </h2>
        {selectedPass && (
          <span className="font-mono text-xs text-sky-300">
            {selectedPass.pass_id} · max {selectedPass.max_elevation_deg}°
          </span>
        )}
      </div>

      <div className="flex justify-center">
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label={
            selectedPass
              ? `Polar sky plot for ${selectedPass.pass_id}, rising at azimuth ${selectedPass.aos_azimuth_deg} degrees, peaking at ${selectedPass.max_elevation_deg} degrees, setting at ${selectedPass.los_azimuth_deg} degrees.`
              : 'Polar sky plot awaiting satellite pass prediction.'
          }
          className="max-w-full"
        >
          {rings.map((el) => {
            const r = R * (1 - el / 90);
            return (
              <g key={el}>
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill="none"
                  stroke="#334155"
                  strokeWidth={el === 0 ? 1.5 : 1}
                />
                {el > 0 && (
                  <text
                    x={cx + 4}
                    y={cy - r - 3}
                    fontSize="12"
                    fill="#94a3b8"
                  >
                    {el}°
                  </text>
                )}
              </g>
            );
          })}

          <line
            x1={cx}
            y1={cy - R}
            x2={cx}
            y2={cy + R}
            stroke="#1e293b"
            strokeWidth="1"
          />
          <line
            x1={cx - R}
            y1={cy}
            x2={cx + R}
            y2={cy}
            stroke="#1e293b"
            strokeWidth="1"
          />

          <text x={cx} y={14} textAnchor="middle" fontSize="12" fill="#e2e8f0">
            N
          </text>
          <text
            x={cx}
            y={size - 4}
            textAnchor="middle"
            fontSize="12"
            fill="#e2e8f0"
          >
            S
          </text>
          <text x={8} y={cy + 4} fontSize="12" fill="#e2e8f0">
            E
          </text>
          <text
            x={size - 8}
            y={cy + 4}
            textAnchor="end"
            fontSize="12"
            fill="#e2e8f0"
          >
            W
          </text>

          {selectedPass && samples.length >= 2 ? (
            <g>
              {segs.map((seg, i) => {
                const ptsStr = seg.points
                  .map((q) => {
                    const p = polarXY(q.azimuth_deg, q.elevation_deg, cx, cy, R);
                    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                  })
                  .join(' ');
                return (
                  <polyline
                    key={i}
                    points={ptsStr}
                    fill="none"
                    stroke={seg.sunlit ? '#38bdf8' : '#94a3b8'}
                    strokeWidth={seg.sunlit ? 3.5 : 2.5}
                    strokeLinecap="round"
                    strokeDasharray={seg.sunlit ? undefined : '5 4'}
                  />
                );
              })}

              {aosPt && (() => {
                const p = polarXY(aosPt.azimuth_deg, aosPt.elevation_deg, cx, cy, R);
                return (
                  <g>
                    <circle cx={p.x} cy={p.y} r={4.5} fill="#34d399" />
                    <text x={p.x + 7} y={p.y + 4} fontSize="12" fill="#34d399">
                      AOS
                    </text>
                  </g>
                );
              })()}

              {culmXY && (
                <g>
                  <rect
                    x={culmXY.x - 5}
                    y={culmXY.y - 5}
                    width={10}
                    height={10}
                    transform={`rotate(45 ${culmXY.x} ${culmXY.y})`}
                    fill="#c084fc"
                  />
                  <text
                    x={culmXY.x + 8}
                    y={culmXY.y - 6}
                    fontSize="12"
                    fill="#e9d5ff"
                  >
                    {selectedPass.max_elevation_deg}°
                  </text>
                </g>
              )}

              {losPt && (() => {
                const p = polarXY(losPt.azimuth_deg, losPt.elevation_deg, cx, cy, R);
                return (
                  <g>
                    <circle cx={p.x} cy={p.y} r={4.5} fill="#f8fafc" />
                    <text x={p.x + 7} y={p.y - 4} fontSize="12" fill="#e2e8f0">
                      LOS
                    </text>
                  </g>
                );
              })()}
            </g>
          ) : (
            <text
              x={cx}
              y={cy + 4}
              textAnchor="middle"
              fontSize="12"
              fill="#64748b"
            >
              Awaiting predict_satellite_passes
            </text>
          )}
        </svg>
      </div>

      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
        <li className="inline-flex items-center gap-1.5">
          <svg width="20" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="20" y2="4" stroke="#38bdf8" strokeWidth="3" />
          </svg>
          SUNLIT (solid)
        </li>
        <li className="inline-flex items-center gap-1.5">
          <svg width="20" height="8" aria-hidden="true">
            <line
              x1="0"
              y1="4"
              x2="20"
              y2="4"
              stroke="#94a3b8"
              strokeWidth="2.5"
              strokeDasharray="4 3"
            />
          </svg>
          ECLIPSED (dashed)
        </li>
        <li>Sunlit {selectedPass ? `${Math.round(selectedPass.sunlit_fraction * 100)}%` : '—'}</li>
      </ul>
    </section>
  );
}
