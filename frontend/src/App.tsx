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

  return (
    <div className="min-h-screen bg-[#060a14] text-slate-100">
      {/* Top Mission Control Header */}
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-slate-800 bg-slate-950/90 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-base font-semibold tracking-wide text-slate-50">
            SkyWatch Mission Control
          </h1>
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-400">
            <span>Model</span>
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              disabled={isRunning}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-sky-300 focus:border-sky-400 focus:outline-none disabled:opacity-60"
            >
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <span
            className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 font-mono text-xs text-slate-300"
            aria-label="Current UTC time"
          >
            UTC {utcClock}
          </span>
          <span className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-0.5 text-xs text-emerald-300">
            {displayedKp
              ? `NOAA Kp ${displayedKp.latest} · ${displayedKp.label}`
              : 'NOAA Kp · standby'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {savedRuns.length > 0 && (
            <div className="flex items-center gap-1.5">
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
                className="max-w-[190px] rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 focus:border-sky-400 focus:outline-none disabled:opacity-50"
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
                className="rounded-lg border border-slate-700 bg-slate-900 px-1.5 py-1 font-mono text-xs text-slate-300"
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
            className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs ${
              compareBare
                ? 'border-amber-400 bg-amber-400/15 text-amber-200'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
            }`}
          >
            Compare bare LLM
          </button>

          <button
            type="button"
            disabled={!state.runId}
            onClick={() => setExportOpen(true)}
            className="cursor-pointer rounded-lg border border-sky-400 bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
          >
            Export grading bundle
          </button>
        </div>
      </header>

      {/* 3-Panel Mission Control Grid */}
      <div className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-[290px_minmax(0,1fr)_380px]">
        {/* Left Rail: Mission, Presets, Watchers */}
        <aside className="min-w-0 space-y-4" aria-label="Mission controls">
          <section
            className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-900/70 p-3"
            aria-labelledby="h-mission"
          >
            <h2 id="h-mission" className="text-sm font-semibold text-slate-100">
              Mission Prompt
            </h2>
            <label htmlFor="mission-prompt" className="sr-only">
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
              className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-xs leading-relaxed text-slate-100 placeholder:text-slate-600 focus:border-sky-400 focus:outline-none"
            />
            <button
              type="button"
              disabled={isRunning || !promptInput.trim()}
              onClick={() => void handleStartMission()}
              className="w-full cursor-pointer rounded-lg bg-sky-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isRunning ? 'Mission running…' : 'Run Mission'}
            </button>
            {startError && (
              <p className="text-xs text-rose-300" role="alert">
                {startError}
              </p>
            )}
          </section>

          <section
            className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3"
            aria-labelledby="h-presets"
          >
            <h2 id="h-presets" className="text-sm font-semibold text-slate-100">
              Curated Demo Presets
            </h2>
            <div className="space-y-1.5">
              {presets.map((p) => (
                <button
                  key={p.preset_id}
                  type="button"
                  disabled={isRunning}
                  aria-pressed={activePresetId === p.preset_id}
                  onClick={() => {
                    setPromptInput(p.prompt);
                    setActivePresetId(p.preset_id);
                    void handleStartMission(p.prompt, p.preset_id);
                  }}
                  className={`w-full cursor-pointer rounded-lg border p-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    activePresetId === p.preset_id
                      ? 'border-sky-400 bg-sky-950/30'
                      : 'border-slate-800 bg-slate-950/60 hover:border-slate-600'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-100">
                    {p.label}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-400">{p.hint}</div>
                </button>
              ))}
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

        {/* Center Canvas: Globe + Ranked Pass Cards + Sky-Dome & Cloud/Doppler */}
        <main className="min-w-0 space-y-4">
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

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <SkyDomeSvg selectedPass={selectedPass} />
            <CloudDopplerSvg
              passes={state.passes}
              selectedPass={selectedPass}
              weather={state.weather}
              score={state.score}
            />
          </div>
        </main>

        {/* Right Rail: Bare LLM Diff + Live Reasoning & Tool Trace */}
        <aside className="min-w-0 space-y-3" aria-label="Agent reasoning trace">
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
