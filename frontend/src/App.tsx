import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  deleteAlert,
  fetchAlerts,
  fetchNotificationSettings,
  fetchPresets,
  fetchReplay,
  fetchRuns,
  openMonitorStream,
  openRunStream,
  sendTestPush,
  simulateAlert,
  startRun,
  updateNotificationSettings,
} from './api';
import { AlertsPanel } from './components/AlertsPanel';
import { BareLlmDiff } from './components/BareLlmDiff';
import { CloudDopplerSvg } from './components/CloudDopplerSvg';
import { ExportDialog } from './components/ExportDialog';
import { GlobePanel } from './components/GlobePanel';
import { PassCards } from './components/PassCards';
import { SkyDomeSvg } from './components/SkyDomeSvg';
import { TracePanel } from './components/TracePanel';
import { INITIAL_RUN_STATE, runReducer } from './state/runReducer';
import type {
  AlertDelivery,
  AlertRule,
  KpInfo,
  LiveSatPosition,
  NotificationSettings,
  PresetItem,
  RunSummary,
} from './types';

export default function App() {
  const [state, dispatch] = useReducer(runReducer, INITIAL_RUN_STATE);

  const [presets, setPresets] = useState<PresetItem[]>([]);
  const [models, setModels] = useState<string[]>([
    'gemini-3.8-flash',
    'gemini-helium',
  ]);
  const [selectedModel, setSelectedModel] = useState('gemini-3.8-flash');
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [promptInput, setPromptInput] = useState('');
  const [compareBare, setCompareBare] = useState(false);

  const [savedRuns, setSavedRuns] = useState<RunSummary[]>([]);
  const [replaySpeed, setReplaySpeed] = useState<'1x' | '2x' | 'instant'>('2x');
  const [exportOpen, setExportOpen] = useState(false);

  const [rules, setRules] = useState<AlertRule[]>([]);
  const [deliveries, setDeliveries] = useState<AlertDelivery[]>([]);
  const [notifSettings, setNotifSettings] =
    useState<NotificationSettings | null>(null);
  const [latestBanner, setLatestBanner] = useState<AlertDelivery | null>(null);

  const [livePos, setLivePos] = useState<LiveSatPosition | null>(null);
  const [liveKp, setLiveKp] = useState<KpInfo | null>(null);
  const [utcClock, setUtcClock] = useState(() =>
    new Date().toISOString().slice(11, 19)
  );
  const [pulsedStepId, setPulsedStepId] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const closeRunStreamRef = useRef<(() => void) | null>(null);
  const sessionTokenRef = useRef(0);
  const pulseTimerRef = useRef<number | null>(null);

  const refreshAlerts = useCallback(async () => {
    try {
      const data = await fetchAlerts();
      setRules(data.rules);
      setDeliveries(data.deliveries);
    } catch {
      // backend may be starting up
    }
  }, []);

  const refreshRuns = useCallback(async () => {
    try {
      const data = await fetchRuns();
      setSavedRuns(data.runs);
    } catch {
      // ignore
    }
  }, []);

  // Tick UTC clock once per second
  useEffect(() => {
    const id = window.setInterval(() => {
      setUtcClock(new Date().toISOString().slice(11, 19));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Bootstrap metadata on mount
  useEffect(() => {
    fetchPresets()
      .then((res) => {
        setPresets(res.presets);
        setModels(res.models);
        setSelectedModel(res.default_model);
        if (res.presets.length > 0) {
          setPromptInput(res.presets[0].prompt);
          setActivePresetId(res.presets[0].preset_id);
        }
      })
      .catch(() => {});
    void refreshRuns();
    void refreshAlerts();
    fetchNotificationSettings()
      .then(setNotifSettings)
      .catch(() => {});
  }, [refreshAlerts, refreshRuns]);

  // Subscribe to persistent monitor SSE stream (1 Hz position, alerts, Kp)
  useEffect(() => {
    const close = openMonitorStream({
      onPosition: (pos) => setLivePos(pos),
      onAlert: (delivery) => {
        setLatestBanner(delivery);
        void refreshAlerts();
      },
      onKp: (kp) => setLiveKp(kp),
    });
    return () => close();
  }, [refreshAlerts]);

  // Cleanup run stream & replay on unmount
  useEffect(() => {
    return () => {
      sessionTokenRef.current += 1;
      closeRunStreamRef.current?.();
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  const triggerStepPulse = useCallback((stepId: string | null) => {
    if (!stepId) return;
    const node = document.getElementById(`trace-${stepId}`);
    if (node) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      node.scrollIntoView({
        block: 'nearest',
        behavior: reduced ? 'auto' : 'smooth',
      });
    }
    setPulsedStepId(null);
    window.requestAnimationFrame(() => {
      setPulsedStepId(stepId);
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
      pulseTimerRef.current = window.setTimeout(() => setPulsedStepId(null), 1500);
    });
  }, []);

  const handleStartMission = async (
    customPrompt?: string,
    presetId?: string | null
  ) => {
    const prompt = (customPrompt ?? promptInput).trim();
    if (!prompt || starting) return;

    // Shared session token invalidates any in-flight replay or prior start
    const myToken = ++sessionTokenRef.current;
    closeRunStreamRef.current?.();
    closeRunStreamRef.current = null;
    setStartError(null);
    setStarting(true);

    try {
      const { run_id } = await startRun({
        prompt,
        compare_bare_llm: compareBare,
        preset_id: presetId ?? activePresetId ?? undefined,
        model: selectedModel,
      });
      if (myToken !== sessionTokenRef.current) return;
      dispatch({ type: 'RESET', mode: 'live', runId: run_id });
      closeRunStreamRef.current = openRunStream(
        run_id,
        (env) => {
          if (myToken !== sessionTokenRef.current) return;
          dispatch({ type: 'SSE_EVENT', event: env });
          if (
            env.type === 'artifact_update' &&
            env.payload.kind === 'alert'
          ) {
            void refreshAlerts();
          }
          if (env.type === 'run_completed' || env.type === 'run_failed') {
            void refreshRuns();
            void refreshAlerts();
          }
        },
        (msg) => {
          if (myToken !== sessionTokenRef.current) return;
          dispatch({ type: 'STREAM_ERROR', message: msg });
        }
      );
    } catch (err) {
      if (myToken !== sessionTokenRef.current) return;
      setStartError(
        err instanceof Error ? err.message : 'Failed to start mission.'
      );
    } finally {
      if (myToken === sessionTokenRef.current) {
        setStarting(false);
      }
    }
  };

  const handleReplayRun = async (runId: string) => {
    if (!runId) return;
    closeRunStreamRef.current?.();
    closeRunStreamRef.current = null;
    const myToken = ++sessionTokenRef.current;
    setStarting(false);
    setStartError(null);

    try {
      const { run, events } = await fetchReplay(runId);
      if (myToken !== sessionTokenRef.current) return;
      setPromptInput(run.prompt);
      dispatch({ type: 'RESET', mode: 'replay', runId });

      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const delayMs =
        replaySpeed === 'instant' || reduced
          ? 0
          : replaySpeed === '2x'
            ? 240
            : 520;

      for (const ev of events) {
        if (myToken !== sessionTokenRef.current) return;
        dispatch({ type: 'SSE_EVENT', event: ev });
        if (
          delayMs > 0 &&
          (ev.type === 'thought' ||
            ev.type === 'tool_result' ||
            ev.type === 'tool_error' ||
            ev.type === 'final_answer')
        ) {
          await new Promise((r) => window.setTimeout(r, delayMs));
        }
      }
      if (myToken === sessionTokenRef.current) {
        dispatch({ type: 'REPLAY_FINISHED' });
      }
    } catch (err) {
      if (myToken !== sessionTokenRef.current) return;
      setStartError(
        err instanceof Error ? err.message : 'Failed to load replay.'
      );
    }
  };

  const selectedPass =
    state.passes && state.selectedPassId
      ? state.passes.passes.find((p) => p.pass_id === state.selectedPassId) ??
        state.passes.passes[0] ??
        null
      : null;

  const isReplay = state.mode === 'replay';
  const displayedKp = isReplay
    ? state.weather?.kp ?? null
    : state.weather?.kp ?? liveKp;
  const isRunning = starting || (state.status === 'running' && state.mode === 'live');


  // Presentation-only values for the header Kp gauge (no state involved)
  const kpValue = displayedKp ? displayedKp.latest : null;
  const kpLit =
    kpValue === null ? 0 : Math.max(0, Math.min(9, Math.round(kpValue)));
  const kpText =
    kpValue === null
      ? 'text-dim'
      : kpValue >= 5
        ? 'text-sig-err'
        : kpValue >= 4
          ? 'text-sig-warn'
          : 'text-sig-ok';
  const kpFill =
    kpValue === null
      ? 'bg-edge'
      : kpValue >= 5
        ? 'bg-sig-err'
        : kpValue >= 4
          ? 'bg-sig-warn'
          : 'bg-sig-ok';

  return (
    <div className="hud-grid min-h-screen bg-void font-sans text-[13px] text-body">
      {/* Top Mission Control Header */}
      <header className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 border-b border-line bg-deck px-5 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-2.5">
            <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
              <circle
                cx="13"
                cy="13"
                r="5"
                fill="none"
                stroke="#5ad7ff"
                strokeWidth="1.5"
              />
              <ellipse
                cx="13"
                cy="13"
                rx="12"
                ry="5"
                fill="none"
                stroke="#5ad7ff"
                strokeWidth="1"
                transform="rotate(-28 13 13)"
              />
              <circle cx="22.6" cy="7.4" r="2" fill="#ffb547" />
            </svg>
            <h1 className="font-display text-[17px] font-bold uppercase tracking-[0.16em] text-white">
              SkyWatch <span className="text-beam">Mission Control</span>
            </h1>
          </div>
          <label className="inline-flex items-center gap-2">
            <span className="lbl">Model</span>
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              disabled={isRunning}
              className="select text-beam"
            >
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <span
            className="inline-flex items-baseline gap-2"
            aria-label="Current UTC time"
          >
            <span className="lbl">UTC</span>
            <span className="font-mono text-base font-medium text-white">
              {utcClock}
            </span>
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="lbl">NOAA Kp</span>
            <span className="flex gap-0.5" aria-hidden="true">
              {Array.from({ length: 9 }, (_, i) => (
                <span
                  key={i}
                  className={`h-3.5 w-[7px] ${i < kpLit ? kpFill : 'bg-line'}`}
                />
              ))}
            </span>
            <span className={`font-mono text-xs font-medium uppercase ${kpText}`}>
              {displayedKp
                ? `${displayedKp.latest} · ${displayedKp.label}`
                : 'standby'}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {state.mode === 'replay' ? (
            <span className="chip chip-solid-warn min-h-9 px-3">
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <path
                  d="M2 6a4 4 0 1 0 1.2-2.8M2 1.5v2.2h2.2"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
              </svg>
              REPLAY
            </span>
          ) : state.mode === 'live' ? (
            <span className="chip min-h-9 border-beam px-3 text-beam">
              <span className="blink" aria-hidden="true">
                ●
              </span>
              LIVE
            </span>
          ) : null}

          {savedRuns.length > 0 && (
            <div className="flex items-center gap-2">
              <label className="sr-only" htmlFor="replay-select">
                Replay saved run
              </label>
              <select
                id="replay-select"
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) void handleReplayRun(e.target.value);
                  e.target.value = '';
                }}
                disabled={isRunning}
                className="select max-w-[200px]"
              >
                <option value="">Replay saved run…</option>
                {savedRuns.map((r) => (
                  <option key={r.run_id} value={r.run_id}>
                    {r.started_at.slice(5, 16)} · {r.prompt.slice(0, 28)}
                  </option>
                ))}
              </select>
              <select
                aria-label="Replay speed"
                value={replaySpeed}
                onChange={(e) =>
                  setReplaySpeed(e.target.value as '1x' | '2x' | 'instant')
                }
                className="select"
              >
                <option value="1x">1x</option>
                <option value="2x">2x</option>
                <option value="instant">Instant</option>
              </select>
            </div>
          )}

          <button
            type="button"
            aria-pressed={compareBare}
            onClick={() => setCompareBare((v) => !v)}
            className={`btn ${
              compareBare ? 'border-sig-warn bg-sig-warn/15 text-sig-warn' : ''
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 border ${
                compareBare ? 'border-sig-warn bg-sig-warn' : 'border-dim'
              }`}
            />
            Compare bare LLM
          </button>

          <button
            type="button"
            disabled={!state.runId}
            onClick={() => setExportOpen(true)}
            className="btn btn-primary"
          >
            Export grading bundle
          </button>
        </div>
      </header>

      {/* Mission Control Grid: controls · trace (hero) · orbital instruments */}
      <div className="grid grid-cols-1 items-start gap-4 px-5 pb-6 pt-4 lg:grid-cols-[270px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)_390px]">
        {/* Left Rail: Mission, Presets, Watchers */}
        <aside className="min-w-0 space-y-4" aria-label="Mission controls">
          <section className="hud space-y-2.5 p-3.5" aria-labelledby="h-mission">
            <h2 id="h-mission" className="hud-title">
              Mission Prompt
            </h2>
            <label htmlFor="mission-prompt" className="lbl block">
              Ask SkyWatch agent
            </label>
            <textarea
              id="mission-prompt"
              rows={4}
              value={promptInput}
              onChange={(e) => {
                setPromptInput(e.target.value);
                setActivePresetId(null);
              }}
              placeholder="Ask SkyWatch to plan an ISS optical pass, compute RF Doppler shift, or arm a sky alert…"
              className="field w-full resize-y p-2.5 text-[13px] leading-relaxed"
            />
            <button
              type="button"
              disabled={isRunning || !promptInput.trim()}
              onClick={() => void handleStartMission()}
              className="btn btn-primary min-h-11 w-full font-display text-sm uppercase tracking-[0.16em]"
            >
              {isRunning ? (
                <>
                  <span className="blink" aria-hidden="true">
                    ●
                  </span>
                  Mission running…
                </>
              ) : (
                'Run Mission'
              )}
            </button>
            {startError && (
              <p className="text-xs text-sig-err" role="alert">
                {startError}
              </p>
            )}
          </section>

          <section className="hud space-y-2 p-3.5" aria-labelledby="h-presets">
            <h2 id="h-presets" className="hud-title">
              Curated Demo Presets
            </h2>
            <div className="space-y-2">
              {presets.map((p, i) => {
                const isActive = activePresetId === p.preset_id;
                return (
                  <button
                    key={p.preset_id}
                    type="button"
                    disabled={isRunning}
                    aria-pressed={isActive}
                    onClick={() => {
                      setPromptInput(p.prompt);
                      setActivePresetId(p.preset_id);
                      void handleStartMission(p.prompt, p.preset_id);
                    }}
                    className={`flex w-full cursor-pointer gap-2.5 border p-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      isActive
                        ? 'border-beam bg-beam/10'
                        : 'border-line bg-void hover:border-edge'
                    }`}
                  >
                    <span
                      className={`font-mono text-xs font-bold ${
                        isActive ? 'text-beam' : 'text-dim'
                      }`}
                    >
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-semibold text-white">
                        {p.label}
                      </span>
                      <span className="mt-0.5 block text-xs text-mute">
                        {p.hint}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <AlertsPanel
            rules={rules}
            deliveries={deliveries}
            settings={notifSettings}
            latestBanner={isReplay ? null : latestBanner}
            onDeleteRule={async (id) => {
              await deleteAlert(id);
              await refreshAlerts();
            }}
            onSaveNtfy={async (topic) => {
              const updated = await updateNotificationSettings(topic);
              setNotifSettings((prev) => ({
                ntfy_topic: updated.ntfy_topic,
                ntfy_configured: updated.ntfy_configured,
                discord_configured: prev?.discord_configured ?? false,
              }));
            }}
            onSimulate={async () => {
              const delivery = await simulateAlert();
              setLatestBanner(delivery);
              await refreshAlerts();
            }}
            onTestPush={async (channel) => {
              await sendTestPush(channel);
            }}
          />
        </aside>

        {/* Centre (hero): Bare LLM Diff + Live Reasoning & Tool Trace */}
        <main className="min-w-0 space-y-4" aria-label="Agent reasoning trace">
          <BareLlmDiff
            visible={compareBare || state.bareResult !== null}
            bareResult={state.bareResult}
            model={state.model || selectedModel}
            tle={state.tle}
            passes={state.passes}
            weather={state.weather}
            score={state.score}
            status={state.status}
          />

          <TracePanel
            steps={state.steps}
            status={state.status}
            iteration={state.iteration}
            maxIterations={state.maxIterations}
            totalMs={state.totalMs}
            selfCorrections={state.selfCorrections}
            model={state.model || selectedModel}
            mode={state.mode}
            errorMessage={state.errorMessage}
            pulsedStepId={pulsedStepId}
            onJumpToStep={(stepId) => triggerStepPulse(stepId)}
          />
        </main>

        {/* Right Rail: Globe + Ranked Pass Cards + Sky-Dome & Cloud/Doppler */}
        <aside
          className="grid min-w-0 grid-cols-1 items-start gap-4 lg:col-span-2 lg:grid-cols-2 xl:col-span-1 xl:grid-cols-1"
          aria-label="Orbital instruments"
        >
          <GlobePanel
            mode={state.mode}
            location={state.location}
            passes={state.passes}
            selectedPass={selectedPass}
            livePosition={isReplay ? null : livePos}
          />

          <PassCards
            key={state.runId ?? 'idle'}
            passes={state.passes}
            weather={state.weather}
            score={state.score}
            selectedPassId={selectedPass?.pass_id ?? null}
            onSelectPass={(passId) => {
              dispatch({ type: 'SELECT_PASS', passId });
              triggerStepPulse(state.scoreStepId);
            }}
          />

          <SkyDomeSvg selectedPass={selectedPass} />
          <CloudDopplerSvg
            passes={state.passes}
            selectedPass={selectedPass}
            weather={state.weather}
            score={state.score}
          />
        </aside>
      </div>

      <ExportDialog
        open={exportOpen}
        runId={state.runId}
        onClose={() => setExportOpen(false)}
      />
    </div>
  );
}
