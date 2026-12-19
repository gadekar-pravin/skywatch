import { useEffect, useMemo, useRef, useState } from 'react';
import Globe from 'globe.gl';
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
      color: '#34d399',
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
        .atmosphereColor('#38bdf8')
        .atmosphereAltitude(0.16)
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
        .ringColor(() => () => 'rgba(52, 211, 153, 0.55)')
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
      const rect = containerRef.current.getBoundingClientRect();
      const w = Math.max(260, Math.floor(rect.width));
      const h = Math.max(300, Math.min(430, Math.floor(w * 0.6)));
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
          color: 'rgba(148, 163, 184, 0.45)',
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
          color: '#38bdf8',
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
          color: '#fbbf24',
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
      className="rounded-xl border border-slate-800 bg-slate-900/70 p-3"
      aria-labelledby="h-globe"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="h-globe" className="text-sm font-semibold text-slate-100">
            Orbital Globe
          </h2>
          {mode === 'replay' ? (
            <span className="rounded-full border border-amber-400/50 bg-amber-400/10 px-2 py-0.5 text-xs text-amber-300">
              REPLAY · Live ticker paused
            </span>
          ) : livePosition ? (
            <span className="rounded-full border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 font-mono text-xs text-amber-200">
              LIVE {livePosition.name}: {livePosition.latitude.toFixed(1)}°,{' '}
              {livePosition.longitude.toFixed(1)}° · {livePosition.altitude_km}{' '}
              km
            </span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={handleCenterObserver}
          className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:border-sky-400"
        >
          {location ? `Center on ${location.name}` : 'Center globe'}
        </button>
      </div>

      {webglError ? (
        <div
          role="alert"
          className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-4 text-xs text-amber-200"
        >
          <p className="font-semibold">3D WebGL Globe unavailable</p>
          <p className="mt-1 text-amber-200/80">
            {webglError} The Polar Sky-Dome, Cloud/Doppler charts, Pass Cards,
            and Reasoning Trace below remain fully operable.
          </p>
        </div>
      ) : (
        <div
          ref={containerRef}
          role="img"
          className="min-h-[300px] w-full overflow-hidden rounded-lg bg-slate-950/80"
          aria-label="Interactive 3D orbital globe showing observer location, live satellite position, and selected pass trajectory"
        />
      )}

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-400" />
            Live position (1 Hz)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-1 w-4 rounded bg-sky-400" />
            Selected future pass
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" />
            Observer footprint
          </span>
        </div>
        {selectedPass && (
          <span className="font-mono text-sky-300">
            Selected: {selectedPass.pass_id} · {selectedPass.culmination_local}
          </span>
        )}
      </div>
    </section>
  );
}
