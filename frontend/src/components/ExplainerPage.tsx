import { useEffect, useRef } from 'react';
import type { PresetItem, RunSummary } from '../types';

interface ExplainerPageProps {
  open: boolean;
  onClose: () => void;
  isStaticReplay: boolean;
  isRunning: boolean;
  presets: PresetItem[];
  presetsLoaded: boolean;
  savedRuns: RunSummary[];
  onRunPreset: (preset: PresetItem) => void;
  onWatchReplay: (runId: string) => void;
  featuredReplayRun: RunSummary | null;
}

const LOOP_STEPS = [
  {
    num: '01',
    title: 'User Prompt',
    body: 'A mission starts with a frozen UTC clock so every pass and weather check shares one consistent timestamp.',
  },
  {
    num: '02',
    title: 'Gemini JSON Turn',
    body: 'The model is instructed to return strict JSON: { thought, tool_name, tool_arguments } and call tools instead of guessing orbital numbers.',
  },
  {
    num: '03',
    title: 'Python Tool Runs',
    body: 'Pydantic validates bounds and executes deterministic Skyfield/SGP4 math, weather APIs, or SQLite alert rules.',
  },
  {
    num: '04',
    title: 'Artifact or Error Hint',
    body: 'Large arrays stay in Python behind short IDs (geo_1, pass_1). Errors return structured recovery hints.',
  },
  {
    num: '05',
    title: 'Grounded Answer',
    body: 'Observations feed back into the loop until Gemini emits { thought, answer, evidence_refs } referencing completed steps.',
  },
];

const TOOL_CARDS = [
  {
    title: 'Find location',
    tool: 'geocode_location',
    artifact: 'geo_N',
    source: 'Open-Meteo Geocoding',
    desc: 'Resolves city names to latitude, longitude, elevation, and local timezone with disambiguation.',
  },
  {
    title: 'Get orbit (TLE)',
    tool: 'resolve_and_fetch_tle',
    artifact: 'tle_N',
    source: 'CelesTrak GP + SQLite cache',
    desc: 'Fetches current satellite orbital elements, catching ambiguous names like "ISS" before propagating.',
  },
  {
    title: 'Predict passes',
    tool: 'predict_satellite_passes',
    artifact: 'pass_N',
    source: 'Skyfield + SGP4 + Meeus solar',
    desc: 'Computes rise-to-set arcs, Earth-shadow sunlight fractions, ground tracks, and optional RF Doppler curves.',
  },
  {
    title: 'Check weather',
    tool: 'get_sky_weather_and_space_weather',
    artifact: 'wx_N',
    source: 'Open-Meteo + NOAA SWPC Kp',
    desc: 'Aligns hourly UTC cloud cover to predicted pass times and fetches the latest observed geomagnetic Kp index.',
  },
  {
    title: 'Rank passes',
    tool: 'score_viewing_windows',
    artifact: 'score_N',
    source: 'Deterministic Python scorer',
    desc: 'Filters and scores passes (0–100) for optical viewing or radio downlinks without silently relaxing limits.',
  },
  {
    title: 'Arm alert',
    tool: 'create_sky_alert',
    artifact: 'alert_N',
    source: 'SQLite + asyncio watcher',
    desc: 'Persists countdown, proximity, or Kp alert rules with in-app banners and optional server-only push channels.',
  },
];

const PRESET_CONCEPTS: Record<
  string,
  { badge: string; summary: string; liveNote?: string }
> = {
  'iss-optical-pune': {
    badge: 'Full multi-tool chain',
    summary:
      'Chains geocoding, orbital TLE lookup, SGP4 pass prediction, hourly cloud cover, and optical scoring (plus tool vs. no-tools comparison when recorded).',
  },
  'iss-radio-doppler': {
    badge: 'Selective tool use',
    summary:
      'Recognizes a radio downlink request, skips unnecessary cloud weather lookups, and computes the 145.8 MHz Doppler shift curve.',
  },
  'strict-cloud-recovery': {
    badge: 'Constraint honesty',
    summary:
      'Applies strict elevation and cloud limits and explains why zero passes qualified instead of fabricating a pass or silently relaxing filters.',
  },
  'pass-countdown-alert': {
    badge: 'Self-correction & alerts',
    summary:
      'Demonstrates multi-step self-correction (3 self-corrections captured in the recorded alert run) as the agent resolves ambiguities and falls back to an in-app watcher.',
    liveNote: 'Running live may create a persistent reminder in Alerts.',
  },
};

function findMatchingCompletedRun(
  preset: PresetItem,
  savedRuns: RunSummary[]
): RunSummary | null {
  const target = preset.prompt.trim();
  return (
    savedRuns.find(
      (r) => r.status === 'completed' && r.prompt.trim() === target
    ) ?? null
  );
}

/** Full-screen modal `<dialog>` explaining SkyWatch's purpose and Python ReAct
 *  agent loop while keeping Mission Control mounted underneath. */
export function ExplainerPage({
  open,
  onClose,
  isStaticReplay,
  isRunning,
  presets,
  presetsLoaded,
  savedRuns,
  onRunPreset,
  onWatchReplay,
  featuredReplayRun,
}: ExplainerPageProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
      dlg.scrollTop = 0;
      headingRef.current?.focus();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  // Light-dismiss fallback for browsers without native `<dialog closedby="any">` (e.g. Safari).
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dlg.open) {
        dlg.close();
      }
      pressedOutside = false;
    };

    dlg.addEventListener('pointerdown', onPointerDown);
    dlg.addEventListener('pointerup', onPointerUp);
    return () => {
      dlg.removeEventListener('pointerdown', onPointerDown);
      dlg.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const primaryPreset = presets[0] ?? null;

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-labelledby="h-explainer"
      {...({ closedby: 'any' } as Record<string, string>)}
      className="hud-dialog m-auto h-[min(92dvh,940px)] max-h-[92dvh] w-[min(1040px,95vw)] max-w-none scroll-pt-16 overflow-y-auto border border-beam/60 bg-panel p-0 text-body"
    >
      {/* Sticky header bar */}
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-line bg-deck/95 px-5 py-3.5 backdrop-blur-sm">
        <div className="flex items-center gap-2.5">
          <span className="chip border-beam text-beam">How It Works</span>
          <span className="font-mono text-xs text-mute">
            Python ReAct Agent + Tool Calling Demo
          </span>
        </div>
        <div className="flex items-center gap-2">
          <form method="dialog">
            <button
              value="close"
              className="btn btn-primary min-h-9 px-3.5"
            >
              Open Mission Control
            </button>
          </form>
        </div>
      </div>

      <div className="space-y-8 p-5 sm:p-7">
        {/* 1. Hero */}
        <section className="space-y-3 border-b border-line pb-6">
          <h1
            ref={headingRef}
            id="h-explainer"
            tabIndex={-1}
            className="font-display text-2xl font-bold uppercase tracking-[0.1em] text-white focus:outline-none sm:text-3xl"
          >
            SkyWatch: A Basic Python{' '}
            <span className="text-beam">Agentic AI Loop</span> in Action
          </h1>
          <p className="max-w-[72ch] text-[14.5px] leading-relaxed text-body">
            SkyWatch was built to demonstrate how a small, transparent Python
            agent loop combines an LLM with real deterministic tools. Satellite
            pass prediction is an ideal test case: a standalone language model
            cannot compute orbital mechanics, Earth&apos;s shadow, or hourly
            cloud forecasts—so every tool call and self-correction in the
            console makes the value of agentic tool use immediately visible.
          </p>
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="btn btn-primary min-h-10 px-4"
            >
              Open Mission Control
            </button>
            {isStaticReplay ? (
              <button
                type="button"
                disabled={!featuredReplayRun}
                onClick={() => {
                  if (featuredReplayRun) onWatchReplay(featuredReplayRun.run_id);
                }}
                className="btn btn-accent min-h-10 px-4"
              >
                Watch featured replay
              </button>
            ) : (
              <button
                type="button"
                disabled={isRunning || !primaryPreset}
                onClick={() => {
                  if (primaryPreset) onRunPreset(primaryPreset);
                }}
                className="btn btn-accent min-h-10 px-4"
              >
                {isRunning ? 'Mission running…' : 'Run first example'}
              </button>
            )}
          </div>
        </section>

        {/* 2. Why a bare LLM fails */}
        <section aria-labelledby="h-why-tools" className="space-y-3">
          <div>
            <h2 id="h-why-tools" className="hud-title text-sig-warn">
              Why a Standalone LLM Cannot Do This Alone
            </h2>
            <p className="mt-1 text-xs text-mute">
              Use the console&apos;s{' '}
              <span className="text-body">
                Same Question: Without Tools vs. With Tools
              </span>{' '}
              panel to see this contrast side by side on recorded or live runs.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="border border-line bg-void/70 p-3.5">
              <h3 className="font-mono text-xs font-bold uppercase tracking-[0.1em] text-white">
                Orbital Math &amp; Shadow
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-mute">
                Predicting when the ISS rises above 15°, whether it is sunlit or
                in Earth&apos;s shadow, and its RF Doppler shift requires SGP4
                propagation and 3D Sun-Earth geometry.
              </p>
            </div>
            <div className="border border-line bg-void/70 p-3.5">
              <h3 className="font-mono text-xs font-bold uppercase tracking-[0.1em] text-white">
                Live External Data
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-mute">
                Orbits drift daily and skies change hourly. Tools fetch current
                CelesTrak orbital elements (TLEs), Open-Meteo hourly cloud
                forecasts, and NOAA geomagnetic Kp readings.
              </p>
            </div>
            <div className="border border-line bg-void/70 p-3.5">
              <h3 className="font-mono text-xs font-bold uppercase tracking-[0.1em] text-white">
                Persistent Actions
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-mute">
                A stateless chat response ends once text is printed. SkyWatch
                can arm SQLite alert rules monitored by a background Python
                watcher (disabled on the read-only replay site).
              </p>
            </div>
          </div>
        </section>

        {/* 3. Inside the Python Agent Loop */}
        <section aria-labelledby="h-loop" className="space-y-3.5">
          <div>
            <h2 id="h-loop" className="hud-title text-beam">
              Inside the Python Agent Loop (ReAct)
            </h2>
            <p className="mt-1 text-xs text-mute">
              Implemented in{' '}
              <code className="font-mono text-ink">backend/app/agent/loop.py</code>{' '}
              as a bounded multi-turn JSON loop (up to 12 iterations).
            </p>
          </div>

          {/* Responsive HTML flow */}
          <ol className="grid grid-cols-1 gap-2.5 md:grid-cols-5">
            {LOOP_STEPS.map((s) => (
              <li
                key={s.num}
                className="flex flex-col border border-line border-t-2 border-t-beam bg-void/70 p-3"
              >
                <span className="font-mono text-[11px] font-bold text-beam">
                  STEP {s.num}
                </span>
                <span className="mt-0.5 text-[13px] font-semibold text-white">
                  {s.title}
                </span>
                <p className="mt-1.5 text-xs leading-relaxed text-mute">
                  {s.body}
                </p>
              </li>
            ))}
          </ol>

          {/* Retry branch + reading guide */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="border border-sig-fix/40 bg-sig-fix/5 p-3.5 text-xs leading-relaxed">
              <div className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-sig-fix">
                Retry &amp; Self-Correction Branch
              </div>
              <p className="mt-1.5 text-body">
                When a tool returns a structured error—like{' '}
                <code className="font-mono text-sig-warn">AMBIGUOUS_TARGET</code>{' '}
                (&ldquo;ISS&rdquo; matches multiple objects) or{' '}
                <code className="font-mono text-sig-warn">
                  NO_QUALIFYING_PASSES
                </code>
                —Python sends the error code and recovery hint back to the model.
                On the next turn the agent adjusts its arguments (or reports why
                no pass matched) without crashing or guessing.
              </p>
            </div>
            <div className="border border-line bg-void/70 p-3.5 text-xs leading-relaxed">
              <div className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-white">
                How to Read a Trace Step
              </div>
              <ul className="mt-1.5 space-y-1 text-mute">
                <li>
                  <strong className="text-ink">Thought:</strong> why the agent
                  chose its next move.
                </li>
                <li>
                  <strong className="text-ink">Action:</strong> the exact Python
                  tool and validated arguments.
                </li>
                <li>
                  <strong className="text-ink">Observation &amp; IDs:</strong>{' '}
                  summary plus artifact handles like{' '}
                  <code className="font-mono text-beam">geo_1 → pass_1</code>{' '}
                  passed between tools.
                </li>
                <li>
                  <strong className="text-ink">Verified by steps:</strong>{' '}
                  clickable pills under the final answer jumping straight to the
                  cited completed tool steps.
                </li>
              </ul>
            </div>
          </div>

          <p className="text-[11.5px] leading-relaxed text-dim">
            <strong className="text-mute">Guardrails &amp; caveats:</strong>{' '}
            frozen run clock, duplicate-call prevention, no silent constraint
            relaxation, server-only notification secrets. Optical visibility
            indicates potential visibility based on geometry, darkness, and
            clouds (brightness is not modelled); Doppler shift is a first-order
            estimate; NOAA Kp is the latest observed 3-hour index.
          </p>
        </section>

        {/* 4. The 6 Custom Python Tools */}
        <section aria-labelledby="h-tools" className="space-y-3">
          <h2 id="h-tools" className="hud-title">
            The 6 Custom Python Tools
          </h2>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {TOOL_CARDS.map((t) => (
              <div
                key={t.tool}
                className="flex flex-col justify-between border border-line bg-void/70 p-3"
              >
                <div>
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-[13px] font-semibold text-white">
                      {t.title}
                    </h3>
                    <span className="font-mono text-[11px] text-beam">
                      {t.artifact}
                    </span>
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-dim">
                    {t.tool}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-mute">
                    {t.desc}
                  </p>
                </div>
                <div className="mt-2 border-t border-line/60 pt-1.5 font-mono text-[10.5px] text-dim">
                  {t.source}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 5. Guided Examples */}
        <section aria-labelledby="h-demos" className="space-y-3">
          <div>
            <h2 id="h-demos" className="hud-title">
              What to Try First
            </h2>
            <p className="mt-1 text-xs text-mute">
              {isStaticReplay
                ? 'Select a guided example to watch its recorded step-by-step replay in Mission Control.'
                : 'Each example highlights a different capability of the Python agent loop. Clicking runs the mission immediately.'}
            </p>
          </div>
          {presets.length === 0 ? (
            <p className="text-xs text-mute">
              {presetsLoaded
                ? 'Examples are unavailable right now.'
                : 'Loading examples…'}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {presets.map((p) => {
                const meta = PRESET_CONCEPTS[p.preset_id];
                const matchedReplay = isStaticReplay
                  ? findMatchingCompletedRun(p, savedRuns)
                  : null;
                const actionDisabled = isStaticReplay
                  ? !matchedReplay
                  : isRunning;

                return (
                  <div
                    key={p.preset_id}
                    className="flex flex-col justify-between gap-3 border border-line bg-void/70 p-3.5"
                  >
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-[13.5px] font-semibold text-white">
                          {p.label}
                        </h3>
                        {meta && (
                          <span className="chip border-edge text-beam">
                            {meta.badge}
                          </span>
                        )}
                      </div>
                      <p className="text-xs leading-relaxed text-mute">
                        {meta?.summary ?? p.hint}
                      </p>
                      {!isStaticReplay && meta?.liveNote && (
                        <p className="text-[11px] text-sig-warn">
                          {meta.liveNote}
                        </p>
                      )}
                      {isStaticReplay && matchedReplay && (
                        <p className="font-mono text-[11px] text-dim">
                          Recorded{' '}
                          {matchedReplay.started_at
                            .slice(0, 16)
                            .replace('T', ' ')}{' '}
                          UTC
                        </p>
                      )}
                      {isStaticReplay && !matchedReplay && (
                        <p className="text-[11px] text-dim">
                          No matching completed recording is bundled for this
                          example.
                        </p>
                      )}
                    </div>
                    <div>
                      <button
                        type="button"
                        disabled={actionDisabled}
                        onClick={() => {
                          if (isStaticReplay) {
                            if (matchedReplay) onWatchReplay(matchedReplay.run_id);
                          } else {
                            onRunPreset(p);
                          }
                        }}
                        className="btn btn-accent min-h-8 px-3"
                      >
                        {isStaticReplay
                          ? matchedReplay
                            ? 'Watch replay'
                            : 'Recording unavailable'
                          : isRunning
                            ? 'Mission running…'
                            : 'Run example'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </dialog>
  );
}
