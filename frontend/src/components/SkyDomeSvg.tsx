import type { PassRecord, SkySample } from '../types';
import { InfoTip } from './InfoTip';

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
      className="hud p-3.5"
      aria-labelledby="h-skydome"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h2 id="h-skydome" className="hud-title">
            Sky Dome (Looking Up)
          </h2>
          <InfoTip label="Sky Dome">
            Map of the sky looking straight up: the outer ring is the horizon
            (0°) and the center is overhead (90°). Hold the map above your head
            with N pointing north; east is then on your left, as in the real
            sky. Start and End mark where the pass crosses the minimum elevation
            threshold (typically 15°).
          </InfoTip>
        </div>
        {selectedPass && (
          <span className="font-mono text-xs font-medium text-beam">
            {selectedPass.pass_id} · max {selectedPass.max_elevation_deg}°
          </span>
        )}
      </div>

      <div className="flex justify-center">
        <svg
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label={
            selectedPass
              ? `Polar sky plot for ${selectedPass.pass_id}, starting at azimuth ${selectedPass.aos_azimuth_deg} degrees, peaking at ${selectedPass.max_elevation_deg} degrees, ending at ${selectedPass.los_azimuth_deg} degrees.`
              : 'Polar sky plot awaiting satellite pass prediction.'
          }
          className="h-auto w-full max-w-[320px] font-mono"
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
                  stroke={el === 0 ? 'var(--color-sig-fix)' : 'var(--color-control)'}
                  strokeWidth={el === 0 ? 1.5 : 1}
                />
                <text
                  x={cx + 4}
                  y={el === 0 ? cy - r + 13 : cy - r - 3}
                  fontSize="11"
                  fill="var(--color-mute)"
                >
                  {el}°
                </text>
              </g>
            );
          })}

          <line
            x1={cx}
            y1={cy - R}
            x2={cx}
            y2={cy + R}
            stroke="var(--color-edge)"
            strokeWidth="1"
          />
          <line
            x1={cx - R}
            y1={cy}
            x2={cx + R}
            y2={cy}
            stroke="var(--color-edge)"
            strokeWidth="1"
          />

          <text x={cx} y={14} textAnchor="middle" fontSize="12" fill="var(--color-ink)">
            N
          </text>
          <text
            x={cx}
            y={size - 4}
            textAnchor="middle"
            fontSize="12"
            fill="var(--color-ink)"
          >
            S
          </text>
          <text x={8} y={cy + 4} fontSize="12" fill="var(--color-ink)">
            E
          </text>
          <text
            x={size - 8}
            y={cy + 4}
            textAnchor="end"
            fontSize="12"
            fill="var(--color-ink)"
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
                    stroke={seg.sunlit ? 'var(--color-beam)' : 'var(--color-mute)'}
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
                    <circle cx={p.x} cy={p.y} r={4.5} fill="var(--color-sig-ok)" />
                    <text x={p.x + 7} y={p.y + 4} fontSize="12" fill="var(--color-sig-ok)">
                      Start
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
                    fill="var(--color-sig-final)"
                  />
                  <text
                    x={culmXY.x + 8}
                    y={culmXY.y - 6}
                    fontSize="12"
                    fill="var(--color-sig-final-hi)"
                  >
                    {selectedPass.max_elevation_deg}°
                  </text>
                </g>
              )}

              {losPt && (() => {
                const p = polarXY(losPt.azimuth_deg, losPt.elevation_deg, cx, cy, R);
                return (
                  <g>
                    <circle cx={p.x} cy={p.y} r={4.5} fill="var(--color-white)" />
                    <text x={p.x + 7} y={p.y - 4} fontSize="12" fill="var(--color-ink)">
                      End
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
              fill="var(--color-dim)"
            >
              Run a mission for sky path
            </text>
          )}
        </svg>
      </div>

      <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-mute">
        <li className="inline-flex items-center gap-1.5">
          <svg width="20" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="20" y2="4" stroke="var(--color-beam)" strokeWidth="3" />
          </svg>
          Sunlit (in sunlight)
        </li>
        <li className="inline-flex items-center gap-1.5">
          <svg width="20" height="8" aria-hidden="true">
            <line
              x1="0"
              y1="4"
              x2="20"
              y2="4"
              stroke="var(--color-mute)"
              strokeWidth="2.5"
              strokeDasharray="4 3"
            />
          </svg>
          Eclipsed (in shadow)
        </li>
        <li>{selectedPass ? `${Math.round(selectedPass.sunlit_fraction * 100)}%` : '—'} sunlit</li>
      </ul>
    </section>
  );
}
