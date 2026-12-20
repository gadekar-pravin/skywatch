import { useEffect, useMemo, useRef, useState } from 'react';
import Globe from 'globe.gl';
import { IS_STATIC_REPLAY } from '../api';
import type {
  LiveSatPosition,
  LocationArtifact,
  PassesArtifact,
  PassRecord,
} from '../types';

interface GlobePanelProps {
  mode: 'idle' | 'live' | 'replay';
  location: LocationArtifact | null;
  passes: PassesArtifact | null;
  selectedPass: PassRecord | null;
  livePosition: LiveSatPosition | null;
}

interface GlobePoint {
  lat: number;
  lng: number;
  size: number;
  color: string;
  label: string;
  altitude: number;
}

interface GlobePath {
  coords: Array<[number, number, number]>;
  color: string;
  stroke: number;
  dashLength: number;
  dashGap: number;
}

function splitAtAntimeridian(
  points: Array<{ lat: number; lon: number }>,
  altitude: number
): Array<Array<[number, number, number]>> {
  const segments: Array<Array<[number, number, number]>> = [];
  let current: Array<[number, number, number]> = [];
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (i > 0 && Math.abs(pt.lon - points[i - 1].lon) > 180) {
      if (current.length >= 2) segments.push(current);
      current = [];
    }
    current.push([pt.lat, pt.lon, altitude]);
  }
  if (current.length >= 2) segments.push(current);
  return segments;
}

export function GlobePanel({
  mode,
  location,
  passes,
  selectedPass,
  livePosition,
}: GlobePanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const globeRef = useRef<InstanceType<typeof Globe> | null>(null);
  const livePointRef = useRef<GlobePoint | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);

  const observerPoint = useMemo<GlobePoint | null>(() => {
    if (!location) return null;
    return {
      lat: location.latitude,
      lng: location.longitude,
      size: 0.55,
      color: '#99b02a',
      altitude: 0.01,
      label: `Observer: ${location.name}, ${location.country_code}`,
    };
  }, [location]);

  // Create globe.gl instance once on mount with ResizeObserver and StrictMode-safe cleanup
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;
    let globe: InstanceType<typeof Globe> | null = null;
    try {
      globe = new Globe(el)
        .globeImageUrl('/textures/earth-night.jpg')
        .backgroundColor('rgba(0,0,0,0)')
        .atmosphereColor('#4aa3e0')
        .atmosphereAltitude(0.2)
        .showGraticules(true)
        .pointsTransitionDuration(0)
        .pointLat((d: object) => (d as GlobePoint).lat)
        .pointLng((d: object) => (d as GlobePoint).lng)
        .pointAltitude((d: object) => (d as GlobePoint).altitude)
        .pointRadius((d: object) => (d as GlobePoint).size)
        .pointColor((d: object) => (d as GlobePoint).color)
        .pointLabel((d: object) => (d as GlobePoint).label)
        .pathsData([])
        .pathPoints((d: object) => (d as GlobePath).coords)
        .pathPointLat((p: number[]) => p[0])
        .pathPointLng((p: number[]) => p[1])
        .pathPointAlt((p: number[]) => p[2])
        .pathColor((d: object) => (d as GlobePath).color)
        .pathStroke((d: object) => (d as GlobePath).stroke)
        .pathDashLength((d: object) => (d as GlobePath).dashLength)
        .pathDashGap((d: object) => (d as GlobePath).dashGap)
        .ringsData([])
        .ringColor(() => () => 'rgba(153, 176, 42, 0.6)')
        .ringMaxRadius(15)
        .ringPropagationSpeed(reducedMotion ? 0 : 2.5)
        .ringRepeatPeriod(2200);

      globe.pointOfView({ lat: 18.5, lng: 73.9, altitude: 2.15 }, 0);
      globeRef.current = globe;
      setWebglError(null);
    } catch (err) {
      setWebglError(
        err instanceof Error
          ? err.message
          : 'WebGL context could not be initialized.'
      );
      return;
    }

    const resize = () => {
      if (!globe || !containerRef.current) return;
      // Fit the container width (clientWidth excludes the border) and stay
      // roughly square so the globe matches the sky dome beside it.
      const w = containerRef.current.clientWidth;
      if (w <= 0) return;
      const h = Math.max(200, Math.min(320, w));
      globe.width(w).height(h);
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(el);

    return () => {
      ro.disconnect();
      globeRef.current = null;
      if (globe) {
        try {
          const renderer = globe.renderer();
          (globe as unknown as { _destructor?: () => void })._destructor?.();
          renderer.dispose();
          renderer.forceContextLoss();
        } catch {
          // ignore disposal errors on already-lost context
        }
      }
      el.innerHTML = '';
    };
  }, []);

  // Effect A1: Center camera and observer ring only when location changes (never undo rotation on pass click)
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe) return;
    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;

    if (location) {
      globe.ringsData([{ lat: location.latitude, lng: location.longitude }]);
      globe.pointOfView(
        { lat: location.latitude, lng: location.longitude, altitude: 2.0 },
        reducedMotion ? 0 : 600
      );
    } else {
      globe.ringsData([]);
    }
  }, [location]);

  // Effect A2: Update orbital paths only when passes or selectedPass change
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe) return;

    const paths: GlobePath[] = [];
    if (passes?.context_orbit_track?.length) {
      for (const seg of splitAtAntimeridian(passes.context_orbit_track, 0.012)) {
        paths.push({
          coords: seg,
          color: 'rgba(168, 157, 136, 0.5)',
          stroke: 1.2,
          dashLength: 0.4,
          dashGap: 0.2,
        });
      }
    }
    if (selectedPass?.ground_track?.length) {
      for (const seg of splitAtAntimeridian(selectedPass.ground_track, 0.03)) {
        paths.push({
          coords: seg,
          color: '#4aa3e0',
          stroke: 3.0,
          dashLength: 1,
          dashGap: 0,
        });
      }
    }
    globe.pathsData(paths);
  }, [passes, selectedPass]);

  // Effect B: Update ONLY pointsData using stable object references so markers never flicker/regrow
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe) return;

    const pts: GlobePoint[] = [];
    if (observerPoint) {
      pts.push(observerPoint);
    }
    if (mode !== 'replay' && livePosition) {
      const label = `LIVE: ${livePosition.name} · ${livePosition.altitude_km} km · ${livePosition.speed_km_s} km/s`;
      if (!livePointRef.current) {
        livePointRef.current = {
          lat: livePosition.latitude,
          lng: livePosition.longitude,
          size: 0.72,
          color: '#e8803e',
          altitude: 0.065,
          label,
        };
      } else {
        livePointRef.current.lat = livePosition.latitude;
        livePointRef.current.lng = livePosition.longitude;
        livePointRef.current.label = label;
      }
      pts.push(livePointRef.current);
    }
    globe.pointsData(pts);
  }, [observerPoint, livePosition, mode]);

  const handleCenterObserver = () => {
    const globe = globeRef.current;
    if (!globe) return;
    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;
    const ms = reducedMotion ? 0 : 500;
    if (location) {
      globe.pointOfView(
        { lat: location.latitude, lng: location.longitude, altitude: 2.0 },
        ms
      );
    } else {
      globe.pointOfView({ lat: 18.52, lng: 73.86, altitude: 2.15 }, ms);
    }
  };

  return (
    <section
      className="hud p-3.5"
      aria-labelledby="h-globe"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="h-globe" className="hud-title">
            Orbital Globe
          </h2>
          {mode === 'replay' ? (
            <span className="chip border-edge text-mute">
              Live ticker paused
            </span>
          ) : livePosition ? (
            <span className="chip whitespace-normal border-beam text-beam normal-case tracking-normal">
              LIVE <span className="blink" aria-hidden="true">●</span> {livePosition.name}: {livePosition.latitude.toFixed(1)}°,{' '}
              {livePosition.longitude.toFixed(1)}° · {livePosition.altitude_km}{' '}
              km
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-dim">Drag · zoom</span>
          <button
            type="button"
            onClick={handleCenterObserver}
            aria-label={location ? `Center on ${location.name}` : 'Center globe'}
            title={location ? `Center on ${location.name}` : 'Center globe'}
            className="btn min-h-7 px-2"
          >
            Center
          </button>
        </div>
      </div>

      {webglError ? (
        <div
          role="alert"
          className="border border-sig-warn/60 bg-sig-warn/10 p-4 text-xs text-sig-warn"
        >
          <p className="font-semibold">3D WebGL Globe unavailable</p>
          <p className="mt-1 text-body">
            {webglError} The Polar Sky-Dome, Cloud/Doppler charts, Pass Cards,
            and Reasoning Trace below remain fully operable.
          </p>
        </div>
      ) : (
        <div
          ref={containerRef}
          role="img"
          className="scan relative min-h-[200px] w-full overflow-hidden border border-line bg-void"
          aria-label="Interactive 3D orbital globe showing observer location, live satellite position, and selected pass trajectory"
        />
      )}

      <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-mute">
        {/* The replay site has no live position feed */}
        {mode !== 'replay' && !IS_STATIC_REPLAY && (
          <li className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full bg-sig-warn" />
            Current satellite
          </li>
        )}
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-1 w-4 bg-beam" />
          Selected pass
        </li>
        <li className="inline-flex items-center gap-1.5">
          <svg width="16" height="8" aria-hidden="true">
            <line
              x1="0"
              y1="4"
              x2="16"
              y2="4"
              stroke="rgba(168, 157, 136, 0.75)"
              strokeWidth="1.5"
              strokeDasharray="3 2"
            />
          </svg>
          Orbit track
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full bg-sig-ok" />
          Viewing location
        </li>
      </ul>
    </section>
  );
}
