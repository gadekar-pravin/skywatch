import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import {
  IS_STATIC_REPLAY,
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
import { AgentFlowPlaceholder } from './components/AgentFlowPlaceholder';
import { AlertsPanel } from './components/AlertsPanel';
import { BareLlmDiff } from './components/BareLlmDiff';
import { CloudDopplerSvg } from './components/CloudDopplerSvg';
import { ExplainerPage } from './components/ExplainerPage';
import { ExportDialog } from './components/ExportDialog';
import { GlobePanel } from './components/GlobePanel';
import { InfoTip } from './components/InfoTip';
import { PassCards } from './components/PassCards';
import { SkyDomeSvg } from './components/SkyDomeSvg';
import { Starfield } from './components/Starfield';
import { HeaderHorizon } from './components/HeaderHorizon';
import { LlmIoPanel } from './components/LlmIoPanel';
import { TracePanel } from './components/TracePanel';
import { TypewriterText } from './components/TypewriterText';
import type { SkywatchBrandLiveElement } from './custom-elements';
import { INITIAL_RUN_STATE, runReducer } from './state/runReducer';
import type {
  AlertDelivery,
  AlertRule,
  KpInfo,
  LiveSatPosition,
  NotificationSettings,
  PresetItem,
  RunSummary,
  SseEnvelope,
} from './types';

// React Flow lives in its own chunk, fetched when the step graph first renders
// (only on wide screens, once a run has steps; the idle page never loads it).
const StepGraph = lazy(() => import('./components/StepGraph'));

/** Tailwind's `xl` breakpoint: from here the agent flow sits beside the steps. */
const WIDE_QUERY = '(min-width: 80rem)';

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

const EXPLAINER_HASH = '#how-it-works';

/** Remembers that a visitor closed the replay site's intro strip. */
const INTRO_DISMISSED_KEY = 'skywatch.introDismissed';

function readIntroDismissed(): boolean {
  try {
    return window.localStorage.getItem(INTRO_DISMISSED_KEY) === '1';
  } catch {
    return false; // storage blocked: show the strip
  }
}

/** Preferred preset IDs for the static replay site's initial landing run
 *  (favoring scored runs over unscored ones, choosing the newest match first). */
const PREFERRED_SCORED_PRESET_IDS = new Set([
  'pass-countdown-alert',
  'iss-radio-doppler',
]);

function formatUtcStamp(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ') + ' UTC';
}

function formatRunOptionLabel(run: RunSummary, presets: PresetItem[]): string {
  const stamp = run.started_at.slice(5, 16).replace('T', ' ');
  const matched = presets.find((p) => p.prompt.trim() === run.prompt.trim());
  if (matched) {
    return `${stamp} · ${matched.label}`;
  }
  const clean = run.prompt.trim();
  const shortPrompt = clean.length > 44 ? `${clean.slice(0, 44)}…` : clean;
  return `${stamp} · ${shortPrompt}`;
}

function pickInitialStaticRun(
  runs: RunSummary[],
  presets: PresetItem[]
): RunSummary | null {
  if (runs.length === 0) return null;
  const completed = runs.filter((r) => r.status === 'completed');

  const preferredPrompts = new Set(
    presets
      .filter((p) => PREFERRED_SCORED_PRESET_IDS.has(p.preset_id))
      .map((p) => p.prompt.trim())
  );
  const newestPreferred = completed.find((r) =>
    preferredPrompts.has(r.prompt.trim())
  );
  if (newestPreferred) return newestPreferred;

  const allPresetPrompts = new Set(presets.map((p) => p.prompt.trim()));
  const newestPreset = completed.find((r) =>
    allPresetPrompts.has(r.prompt.trim())
  );
  if (newestPreset) return newestPreset;

  return runs[0];
}

export default function App() {
  const [state, dispatch] = useReducer(runReducer, INITIAL_RUN_STATE);

  const [presets, setPresets] = useState<PresetItem[]>([]);
  const [presetsLoaded, setPresetsLoaded] = useState(false);
  const [models, setModels] = useState<string[]>([
    'gemini-3.8-flash',
    'gemini-helium',
  ]);
  const [selectedModel, setSelectedModel] = useState('gemini-3.8-flash');
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [promptInput, setPromptInput] = useState('');
  // On by default so each live run also records the no-tools baseline. The
  // static replay site has no toggle; it shows the comparison when a run has one.
  const [compareBare, setCompareBare] = useState(!IS_STATIC_REPLAY);

  const [savedRuns, setSavedRuns] = useState<RunSummary[]>([]);
  const [replaySpeed, setReplaySpeed] = useState<'1x' | '2x' | 'instant'>('1x');
  const [exportOpen, setExportOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [explainerOpen, setExplainerOpen] = useState(
    () => window.location.hash === EXPLAINER_HASH
  );
  const [introDismissed, setIntroDismissed] = useState(readIntroDismissed);
  // The replay site's run picker pulses (and, after a replay, shows a callout)
  // until the visitor first uses it.
  const [replayPickerUsed, setReplayPickerUsed] = useState(!IS_STATIC_REPLAY);
  // Wide screens show the agent flow beside the steps; narrower ones show
  // the compact step strip in the trace header instead.
  const isWide = useMediaQuery(WIDE_QUERY);

  const [rules, setRules] = useState<AlertRule[]>([]);
  const [deliveries, setDeliveries] = useState<AlertDelivery[]>([]);
  const [notifSettings, setNotifSettings] =
    useState<NotificationSettings | null>(null);
  const [latestBanner, setLatestBanner] = useState<AlertDelivery | null>(null);

  const [livePos, setLivePos] = useState<LiveSatPosition | null>(null);
  const [liveKp, setLiveKp] = useState<KpInfo | null>(null);
  const [pulsedStepId, setPulsedStepId] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // The prompt of the run on screen; the command bar shrinks to echo it.
  const [runPrompt, setRunPrompt] = useState<string | null>(null);
  const [runStartedAt, setRunStartedAt] = useState<string | null>(null);
  const [editingPrompt, setEditingPrompt] = useState(false);

  const closeRunStreamRef = useRef<(() => void) | null>(null);
  const sessionTokenRef = useRef(0);
  const pulseTimerRef = useRef<number | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const brandRef = useRef<SkywatchBrandLiveElement | null>(null);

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

  // Console scroll position to return to when leaving the explainer page.
  const consoleScrollRef = useRef(0);
  const explainerOpenRef = useRef(explainerOpen);

  // Sync `#how-it-works` hash with the explainer page (Back/Forward safe;
  // other hashes like `#trace-*` and `#mission-result` leave Mission Control open).
  useEffect(() => {
    const syncHash = (e: Event) => {
      const next = window.location.hash === EXPLAINER_HASH;
      if (next && !explainerOpenRef.current) {
        consoleScrollRef.current = window.scrollY;
      }
      // Back on the console's history entry (the browser has skipped its own
      // scroll restore by now): hand scroll restoration back to the browser.
      if (!next && e.type === 'hashchange') {
        window.history.scrollRestoration = 'auto';
      }
      setExplainerOpen(next);
    };
    window.addEventListener('hashchange', syncHash);
    window.addEventListener('popstate', syncHash);
    return () => {
      window.removeEventListener('hashchange', syncHash);
      window.removeEventListener('popstate', syncHash);
    };
  }, []);

  const openExplainer = useCallback(() => {
    if (!explainerOpenRef.current) consoleScrollRef.current = window.scrollY;
    setExplainerOpen(true);
    if (window.location.hash !== EXPLAINER_HASH) {
      // Scroll restoration is per history entry: turn it off on the console's
      // entry so returning to it can't undo the layout effect below.
      window.history.scrollRestoration = 'manual';
      window.history.pushState(
        { skywatchExplainer: true },
        '',
        `${window.location.pathname}${window.location.search}${EXPLAINER_HASH}`
      );
    }
  }, []);

  const closeExplainer = useCallback(() => {
    setExplainerOpen(false);
    if (window.location.hash === EXPLAINER_HASH) {
      const st = window.history.state as { skywatchExplainer?: boolean } | null;
      if (st?.skywatchExplainer) {
        window.history.back();
      } else {
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${window.location.search}`
        );
      }
    }
  }, []);

  // The header brand links home: back to Mission Control, at the top.
  // Modified clicks (new tab, etc.) keep the link's default behaviour.
  useEffect(() => {
    const el = brandRef.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      const onBrand = e
        .composedPath()
        .some((n) => n instanceof HTMLAnchorElement && n.classList.contains('brand'));
      if (!onBrand || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      e.preventDefault();
      if (explainerOpenRef.current) {
        consoleScrollRef.current = 0;
        closeExplainer();
      } else {
        window.scrollTo(0, 0);
      }
    };
    el.addEventListener('click', onClick);
    return () => el.removeEventListener('click', onClick);
  }, [closeExplainer]);

  // The explainer replaces the console in the page flow: start it at the top,
  // and put the console back where it was on the way out.
  const explainerMountedRef = useRef(false);
  useLayoutEffect(() => {
    explainerOpenRef.current = explainerOpen;
    if (!explainerMountedRef.current) {
      explainerMountedRef.current = true;
      return;
    }
    window.scrollTo(0, explainerOpen ? 0 : consoleScrollRef.current);
  }, [explainerOpen]);

  // Publish the sticky header's height as --header-h, so anchors and the
  // sticky agent flow column sit below it instead of under it.
  useLayoutEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const root = document.documentElement;
    const sync = () => root.style.setProperty('--header-h', `${el.offsetHeight}px`);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--header-h');
    };
  }, []);

  // Feed the header strip from the 1 Hz monitor stream. Without updates for
  // 15 s it shows STALE on its own.
  useEffect(() => {
    if (!livePos) return;
    brandRef.current?.update({
      lat: livePos.latitude,
      lon: livePos.longitude,
      altKm: livePos.altitude_km,
      epoch: livePos.tle_epoch_utc,
    });
  }, [livePos]);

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
      .catch(() => {})
      .finally(() => setPresetsLoaded(true));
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

  const triggerStepPulse = useCallback((stepId: string | null, scroll = true) => {
    if (!stepId) return;
    setPulsedStepId(null);
    window.requestAnimationFrame(() => {
      const node = document.getElementById(`trace-${stepId}`);
      if (node && scroll) {
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        node.scrollIntoView({
          block: 'nearest',
          behavior: reduced ? 'auto' : 'smooth',
        });
      }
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
      setRunPrompt(prompt);
      setRunStartedAt(null);
      setEditingPrompt(false);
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

  // The replay last fetched, kept so the replay site can start it on demand
  // and play it again. `replayCued` is true while it waits for Start.
  const [loadedReplay, setLoadedReplay] = useState<{
    run: RunSummary;
    events: SseEnvelope[];
  } | null>(null);
  const [replayCued, setReplayCued] = useState(false);
  // The replay site's "press Start" tip, until closed for this visit
  const [startTipClosed, setStartTipClosed] = useState(false);
  // The How it works page's Pause animations button also stills the starfield
  const [explainerMotionPaused, setExplainerMotionPaused] = useState(false);

  // Plays a fetched replay from the start. `speed` overrides the picker
  // (Skip to result plays at instant).
  const playReplay = async (
    replay: { run: RunSummary; events: SseEnvelope[] },
    speed: typeof replaySpeed = replaySpeed
  ) => {
    const { run, events } = replay;
    autoReplayStartedRef.current = true;
    closeRunStreamRef.current?.();
    closeRunStreamRef.current = null;
    const myToken = ++sessionTokenRef.current;
    setStarting(false);
    setStartError(null);
    setReplayCued(false);
    setPromptInput(run.prompt);
    dispatch({ type: 'RESET', mode: 'replay', runId: run.run_id });
    setRunPrompt(run.prompt);
    setRunStartedAt(run.started_at);
    setEditingPrompt(false);

    // 1x plays each event at its recorded offset from the start of the
    // run, so a replay takes as long as the live run did; 2x at half.
    // Recorded timestamps are whole seconds, so each readable step also
    // holds for a short minimum; that time comes out of the next recorded
    // gap rather than adding to the total.
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const instant = speed === 'instant' || reduced;
    const rate = speed === '2x' ? 2 : 1;
    const minStepMs = speed === '2x' ? 240 : 520;
    const firstTs = Date.parse(events[0]?.ts ?? '');
    const playStart = performance.now();
    let holdUntil = playStart;

    for (const ev of events) {
      if (!instant) {
        const offsetMs = (Date.parse(ev.ts) - firstTs) / rate;
        const dueAt = Math.max(
          Number.isFinite(offsetMs) ? playStart + offsetMs : 0,
          holdUntil
        );
        const waitMs = dueAt - performance.now();
        if (waitMs > 0) {
          await new Promise((r) => window.setTimeout(r, waitMs));
        }
      }
      if (myToken !== sessionTokenRef.current) return;
      dispatch({ type: 'SSE_EVENT', event: ev });
      if (
        ev.type === 'thought' ||
        ev.type === 'tool_result' ||
        ev.type === 'tool_error' ||
        ev.type === 'final_answer'
      ) {
        holdUntil = performance.now() + minStepMs;
      }
    }
    if (myToken === sessionTokenRef.current) {
      dispatch({ type: 'REPLAY_FINISHED' });
    }
  };

  // Fetches a saved run and plays it, or with `cue`, shows its mission and
  // waits for Start (the replay site's first run).
  const handleReplayRun = async (runId: string, { cue = false } = {}) => {
    if (!runId) return;
    // Prevent a delayed initial auto-replay from overriding a manual choice.
    autoReplayStartedRef.current = true;
    closeRunStreamRef.current?.();
    closeRunStreamRef.current = null;
    // A run on screen still playing is cancelled by the token below; if the
    // new run then fails to load, mark it failed instead of leaving it
    // "running" forever.
    const interruptsRun = state.status === 'running';
    const myToken = ++sessionTokenRef.current;
    setStarting(false);
    setStartError(null);

    try {
      const replay = await fetchReplay(runId);
      if (myToken !== sessionTokenRef.current) return;
      setLoadedReplay(replay);
      if (cue) {
        dispatch({ type: 'RESET', mode: 'idle', runId: null });
        setPromptInput(replay.run.prompt);
        setRunPrompt(replay.run.prompt);
        setRunStartedAt(replay.run.started_at);
        setEditingPrompt(false);
        setReplayCued(true);
        return;
      }
      await playReplay(replay);
    } catch (err) {
      if (myToken !== sessionTokenRef.current) return;
      const message = err instanceof Error ? err.message : 'Failed to load replay.';
      setStartError(message);
      if (interruptsRun) {
        dispatch({ type: 'STREAM_ERROR', message: `Stopped: the next replay failed to load (${message}).` });
      }
    }
  };

  // Static replay site: open on a strong saved preset run instead of an empty
  // page, cued so the visitor starts it.
  // Defer while the `#how-it-works` explainer is open so direct links don't waste playback.
  const autoReplayStartedRef = useRef(false);
  const featuredStaticRun = presetsLoaded
    ? pickInitialStaticRun(savedRuns, presets)
    : null;
  useEffect(() => {
    if (!IS_STATIC_REPLAY || autoReplayStartedRef.current || explainerOpen) {
      return;
    }
    if (!presetsLoaded || savedRuns.length === 0) return;
    const initialRun = pickInitialStaticRun(savedRuns, presets);
    if (!initialRun) return;
    autoReplayStartedRef.current = true;
    void handleReplayRun(initialRun.run_id, { cue: true });
    // handleReplayRun is recreated each render; the ref keeps this to one call.
  }, [savedRuns, presets, presetsLoaded, explainerOpen]);

  const selectedPass =
    state.passes && state.selectedPassId
      ? state.passes.passes.find((p) => p.pass_id === state.selectedPassId) ??
        state.passes.passes[0] ??
        null
      : null;

  const passIds = useMemo(
    () => new Set(state.passes?.passes.map((p) => p.pass_id) ?? []),
    [state.passes]
  );
  // A pass ID clicked in the answer: select it and bring the instruments
  // (table, globe, sky dome) into view.
  const openPass = useCallback((passId: string) => {
    dispatch({ type: 'SELECT_PASS', passId });
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById('instruments')?.scrollIntoView({
      block: 'start',
      behavior: reduced ? 'auto' : 'smooth',
    });
  }, []);

  const isReplay = state.mode === 'replay';
  const replayPlaying = isReplay && state.status === 'running';
  // Replay site: once a replay ends, point at the run picker with a callout
  // until the visitor opens the picker or closes the callout.
  const showRunCallout =
    IS_STATIC_REPLAY &&
    !replayPickerUsed &&
    !explainerOpen &&
    isReplay &&
    (state.status === 'completed' || state.status === 'failed') &&
    savedRuns.length > 1;
  const displayedKp = isReplay
    ? state.weather?.kp ?? null
    : state.weather?.kp ?? liveKp;
  const isRunning = starting || (state.status === 'running' && state.mode === 'live');
  // The static replay site has no agent to run, so it only ever echoes a run.
  const showPromptEditor =
    !IS_STATIC_REPLAY && (editingPrompt || runPrompt === null);
  const activePreset = presets.find((p) => p.preset_id === activePresetId) ?? null;
  const armedCount = rules.filter((r) => r.active).length;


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
    <div className="hud-grid min-h-screen font-sans text-[13px] text-body">
      {/* Page backdrop: body paints --color-page, the starfield sits on it */}
      <Starfield paused={explainerOpen && explainerMotionPaused} />
      {/* Top Mission Control Header */}
      <header
        ref={headerRef}
        className="app-header z-30 flex flex-col gap-y-2.5 border-b border-line bg-page/95 px-5 py-2.5 md:px-10 backdrop-blur-sm md:sticky md:top-0"
      >
        <h1 className="sr-only">SkyWatch Mission Control</h1>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {/* The static replay site has no position feed, so it shows the
              brand only rather than a badge stuck on WAIT. */}
          <skywatch-brand-live
            ref={brandRef}
            satellite={livePos?.name ?? 'ISS'}
            brand-only={IS_STATIC_REPLAY ? '' : undefined}
            title={
              IS_STATIC_REPLAY
                ? undefined
                : 'Position of the tracked satellite, calculated every second from its orbit data (TLE). STALE means no update for 15 s.'
            }
          />
          <span className="inline-flex items-center gap-2">
            <span className="lbl">Space Weather (Kp)</span>
            <InfoTip label="Space Weather (Kp)">
              Observed planetary geomagnetic activity (0–9). Values 5+ indicate
              geomagnetic storms that can disrupt radio signals and trigger
              auroras.
            </InfoTip>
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
                : '—'}
            </span>
          </span>
          <a
            href="https://github.com/gadekar-pravin/skywatch"
            target="_blank"
            rel="noopener noreferrer"
            title="View the SkyWatch source code on GitHub (opens in a new tab)"
            className="btn ml-auto no-underline"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
              <path
                fill="currentColor"
                d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
              />
            </svg>
            GitHub
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {state.mode === 'replay' ? (
            <span className="chip min-h-9 border-sig-warn px-3 text-sig-warn">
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

          {!IS_STATIC_REPLAY && (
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
          )}

          {savedRuns.length > 0 && (
            <div className="relative flex items-center gap-2">
              <label className="sr-only" htmlFor="replay-select">
                Replay saved run
              </label>
              <select
                id="replay-select"
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) {
                    if (explainerOpenRef.current) {
                      consoleScrollRef.current = 0;
                      closeExplainer();
                    }
                    void handleReplayRun(e.target.value);
                  }
                  e.target.value = '';
                }}
                onFocus={() => setReplayPickerUsed(true)}
                onPointerDown={() => setReplayPickerUsed(true)}
                disabled={isRunning}
                className={`select max-w-[260px] ${
                  replayPickerUsed || replayCued
                    ? ''
                    : showRunCallout
                      ? 'select-callout'
                      : 'select-beckon'
                }`}
              >
                <option value="">Replay saved run…</option>
                {savedRuns.map((r) => (
                  <option key={r.run_id} value={r.run_id}>
                    {formatRunOptionLabel(r, presets)}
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
              {showRunCallout && (
                <div
                  role="status"
                  className="run-callout absolute left-0 top-full z-40 mt-3 flex w-max max-w-[calc(100vw-2.5rem)] items-center gap-3 border border-brand-hi bg-deck py-2 pl-3 pr-1.5 text-[12.5px] text-ink shadow-lg shadow-black/40"
                >
                  <span>
                    <span className="font-semibold text-brand-hi">
                      ▲ {savedRuns.length - 1} more recorded runs.
                    </span>{' '}
                    Pick one to watch next.
                  </span>
                  <button
                    type="button"
                    aria-label="Close tip"
                    title="Close tip"
                    onClick={() => setReplayPickerUsed(true)}
                    className="btn min-h-7 border-transparent px-2 text-mute"
                  >
                    ✕
                  </button>
                </div>
              )}
            </div>
          )}

          {!IS_STATIC_REPLAY && (
            <>
              <button
                type="button"
                aria-haspopup="dialog"
                aria-label={`Alerts, ${armedCount} armed`}
                onClick={() => setAlertsOpen(true)}
                className={`btn ${armedCount > 0 ? 'border-sig-ok text-sig-ok' : ''}`}
              >
                Alerts
                <span className="font-bold">{armedCount}</span>
                armed
              </button>

              <button
                type="button"
                aria-pressed={compareBare}
                title="Also ask the AI with no tools so you can compare answers with and without live data"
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
            </>
          )}

          <button
            type="button"
            disabled={!state.runId}
            title="View, copy, or download redacted run logs (.jsonl, .md, and tool matrix)"
            onClick={() => setExportOpen(true)}
            className="btn"
          >
            Export grading bundle
          </button>

          <button
            type="button"
            aria-current={explainerOpen ? 'page' : undefined}
            onClick={openExplainer}
            className="btn btn-primary font-display text-sm uppercase tracking-[0.16em]"
          >
            How it works
          </button>

          {/* Cosmetic: fills the gap the replay site's hidden live controls leave */}
          {IS_STATIC_REPLAY && (
            <HeaderHorizon paused={explainerOpen && explainerMotionPaused} />
          )}

          <skywatch-utc-clock
            className="ml-auto pl-2"
            title="Coordinated Universal Time, used for orbital predictions"
          />
        </div>
      </header>

      {/* Mission Control stays mounted while the explainer page shows, so the
          globe, step graph and any live run stream keep their state. */}
      <div hidden={explainerOpen}>
      {/* Replay site intro: tells a first-time visitor what they are watching
          and points to the explainer. Closing it is remembered per browser. */}
      {IS_STATIC_REPLAY && !introDismissed && (
        <section
          aria-labelledby="h-intro"
          className="flex flex-wrap items-center gap-x-5 gap-y-2.5 border-b border-beam/30 bg-[color-mix(in_srgb,var(--color-beam)_7%,var(--color-page))] px-5 py-3 md:px-10"
        >
          <div className="min-w-0 flex-1 basis-[28rem]">
            <h2 id="h-intro" className="hud-title text-beam">
              What you are watching
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-body">
              SkyWatch is a Python AI agent that answers sky-watching questions,
              like when the ISS will pass overhead and whether the sky will be
              clear, by calling live orbit and weather tools. This page replays
              recorded runs step by step. New here?{' '}
              <button
                type="button"
                onClick={openExplainer}
                className="font-semibold text-beam underline decoration-beam/50 underline-offset-2 hover:text-white"
              >
                See how the agent works →
              </button>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Close intro"
              title="Close intro"
              onClick={() => {
                setIntroDismissed(true);
                try {
                  window.localStorage.setItem(INTRO_DISMISSED_KEY, '1');
                } catch {
                  // storage blocked: closed for this visit only
                }
              }}
              className="btn min-h-9 px-3 text-mute"
            >
              ✕
            </button>
          </div>
        </section>
      )}
      {/* Command bar: the question. Full editor when idle, a one-line echo of
          the run's prompt once a run is on screen. */}
      <section
        aria-labelledby="h-mission"
        className="border-b border-line px-5 py-4 md:px-10 md:py-6"
      >
        <h2 id="h-mission" className="sr-only">
          Mission prompt
        </h2>
        {showPromptEditor ? (
          <div className="space-y-3">
            <label htmlFor="mission-prompt" className="lbl block">
              Ask the SkyWatch agent
            </label>
            <div className="flex flex-col gap-3 md:flex-row md:items-stretch">
              <textarea
                id="mission-prompt"
                rows={2}
                value={promptInput}
                onChange={(e) => {
                  setPromptInput(e.target.value);
                  setActivePresetId(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void handleStartMission();
                  }
                }}
                placeholder="Ask SkyWatch to plan an ISS optical pass, compute RF Doppler shift, or arm a sky alert…"
                className="field min-h-[68px] flex-1 resize-y px-4 py-3 text-[16px] leading-relaxed"
              />
              <div className="flex gap-2 md:w-[200px] md:flex-col">
                <button
                  type="button"
                  disabled={isRunning || !promptInput.trim()}
                  onClick={() => void handleStartMission()}
                  className="btn btn-primary min-h-12 flex-1 font-display text-sm uppercase tracking-[0.16em]"
                >
                  {isRunning ? (
                    <>
                      <span className="blink" aria-hidden="true">
                        ●
                      </span>
                      Running…
                    </>
                  ) : (
                    'Run Mission'
                  )}
                </button>
                {runPrompt !== null && (
                  <button
                    type="button"
                    onClick={() => setEditingPrompt(false)}
                    className="btn"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
            {presets.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="lbl mr-1">Quick examples (click to run)</span>
                  {presets.map((p) => {
                    const isActive = activePresetId === p.preset_id;
                    return (
                      <button
                        key={p.preset_id}
                        type="button"
                        disabled={isRunning}
                        aria-pressed={isActive}
                        title={p.hint}
                        onClick={() => {
                          setPromptInput(p.prompt);
                          setActivePresetId(p.preset_id);
                          void handleStartMission(p.prompt, p.preset_id);
                        }}
                        className={`btn min-h-8 px-3 font-sans text-[12.5px] ${
                          isActive ? 'border-beam text-beam' : 'text-mute'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                {activePreset && (
                  <p className="text-xs text-dim">
                    Selected example: {activePreset.hint}
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-l-[3px] border-beam bg-[color-mix(in_srgb,var(--color-beam)_7%,var(--color-deck))] px-4 py-3">
            <span className="lbl text-beam">Mission</span>
            <p className="line-clamp-2 min-w-0 flex-1 text-[18px] font-semibold leading-snug text-white">
              {runPrompt ?? 'Loading the latest saved run…'}
            </p>
            {!IS_STATIC_REPLAY && (
              <button
                type="button"
                disabled={isRunning}
                onClick={() => setEditingPrompt(true)}
                className="btn btn-primary font-display text-sm uppercase tracking-[0.16em]"
              >
                New mission
              </button>
            )}
            {/* Replay site: the first run waits for Start; after any run
                ends it can be played again. */}
            {IS_STATIC_REPLAY && loadedReplay && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                {replayCued || replayPlaying ? (
                  <>
                    <span className="relative">
                      <button
                        type="button"
                        disabled={replayPlaying}
                        onClick={() => void playReplay(loadedReplay)}
                        className={`btn btn-primary font-display text-sm uppercase tracking-[0.16em] ${
                          replayCued ? 'start-beckon' : ''
                        }`}
                      >
                        {replayPlaying ? 'Playing…' : '▶ Start replay'}
                      </button>
                      {replayCued && !startTipClosed && !explainerOpen && (
                        <div
                          role="status"
                          className="run-callout start-callout absolute left-0 top-full z-40 mt-3 flex w-[min(22rem,calc(100vw-2.5rem))] items-start gap-3 border border-brand-hi bg-deck py-2 pl-3 pr-1.5 text-left text-[12.5px] normal-case tracking-normal text-ink shadow-lg shadow-black/40 md:left-auto md:right-0"
                        >
                          <span>
                            <span className="font-semibold text-brand-hi">
                              ▲ Start here.
                            </span>{' '}
                            Press Start replay to watch the agent solve this
                            mission step by step.
                          </span>
                          <button
                            type="button"
                            aria-label="Close tip"
                            title="Close tip"
                            onClick={() => setStartTipClosed(true)}
                            className="btn min-h-7 border-transparent px-2 text-mute"
                          >
                            ✕
                          </button>
                        </div>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => void playReplay(loadedReplay, 'instant')}
                      className="text-xs text-beam underline decoration-beam/50 underline-offset-2 hover:text-white"
                    >
                      Skip to result
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => void playReplay(loadedReplay)}
                    className="btn btn-primary font-display text-sm uppercase tracking-[0.16em]"
                  >
                    ↻ Replay again
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {IS_STATIC_REPLAY ? (
          <TypewriterText
            className="mt-2 text-xs text-mute"
            segments={[
              { text: 'Read-only replay site: these are recorded runs of the SkyWatch agent, played back step by step.' },
              ...(runStartedAt
                ? [
                    { text: ' ' },
                    { text: `Recorded ${formatUtcStamp(runStartedAt)}`, className: 'font-mono text-body' },
                    { text: '.' },
                  ]
                : []),
              { text: ' Pick another recording from ' },
              { text: 'Replay saved run…', className: 'text-body' },
              { text: ' above.' },
            ]}
          />
        ) : isReplay && runStartedAt ? (
          <TypewriterText
            className="mt-2 text-xs text-mute"
            segments={[
              { text: 'Replaying recorded run from ' },
              { text: formatUtcStamp(runStartedAt), className: 'font-mono text-body' },
              { text: ' (live satellite position and alert banners are hidden during replay).' },
            ]}
          />
        ) : null}
        {startError && (
          <p className="mt-2 text-xs text-sig-err" role="alert">
            {startError}
          </p>
        )}
      </section>

      {/* Idle onboarding strip: sits full-width above the agent flow and the
          reasoning chain. */}
      {!IS_STATIC_REPLAY && state.status === 'idle' && state.steps.length === 0 && (
        <section
          aria-labelledby="h-onboarding"
          className="px-5 pt-4 md:px-10 md:pt-8"
        >
          <div className="hud border-beam/30 px-4 py-3.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="h-onboarding" className="hud-title text-beam">
                How SkyWatch Works
              </h2>
              <button
                type="button"
                onClick={openExplainer}
                className="cursor-pointer font-mono text-xs text-beam underline underline-offset-2 hover:text-white"
              >
                How the Python agent works →
              </button>
            </div>
            <p className="mt-1.5 text-[13px] leading-relaxed text-body">
              SkyWatch shows how a Python AI agent uses tools to predict
              satellite passes. Pick an example above to run it, follow each
              step, then select a pass to see where to look.
            </p>
            <ol className="mt-3 grid grid-cols-1 gap-2.5 text-xs md:grid-cols-3">
              <li className="border border-line bg-void/60 px-3 py-2">
                <span className="font-mono font-bold text-beam">01</span>{' '}
                <span className="font-semibold text-ink">Start a mission</span>
                <p className="mt-0.5 text-mute">
                  Click any quick example above or ask about a satellite and
                  city.
                </p>
              </li>
              <li className="border border-line bg-void/60 px-3 py-2">
                <span className="font-mono font-bold text-beam">02</span>{' '}
                <span className="font-semibold text-ink">
                  Watch the agent work
                </span>
                <p className="mt-0.5 text-mute">
                  See each thought, tool call, live orbit calculation, and cloud
                  check stream in.
                </p>
              </li>
              <li className="border border-line bg-void/60 px-3 py-2">
                <span className="font-mono font-bold text-beam">03</span>{' '}
                <span className="font-semibold text-ink">
                  Inspect any pass
                </span>
                <p className="mt-0.5 text-mute">
                  Select a ranked pass to plot its ground track on the 3D globe
                  and path across the sky map.
                </p>
              </li>
            </ol>
          </div>
        </section>
      )}

      {/* New-alert banner stays on the page; the full alerts panel is a drawer */}
      {!isReplay && latestBanner && (
        <div className="px-5 pt-4 md:px-10 md:pt-8">
          <div className="step-in flex items-start justify-between gap-3 border border-sig-warn bg-[color-mix(in_srgb,var(--color-sig-warn)_15%,var(--color-page))] p-2.5 text-xs text-sig-warn">
            <p role="status" aria-live="polite" className="min-w-0 flex-1 break-words">
              {latestBanner.message}
            </p>
            <button
              type="button"
              onClick={() => setLatestBanner(null)}
              className="btn min-h-7 px-2"
              aria-label="Dismiss alert banner"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Reasoning: the agent flow (sticky, wide screens only) beside the
          step cards it maps, so the graph and the trace read together. */}
      <div className="grid grid-cols-1 items-start gap-4 px-5 pb-4 pt-4 md:gap-8 md:px-10 md:pb-8 md:pt-8 xl:grid-cols-[360px_minmax(0,1fr)] 2xl:grid-cols-[400px_minmax(0,1fr)]">
        {isWide && (
          <div className="flex max-h-[calc(100dvh_-_var(--header-h,0px)_-_2rem)] min-w-0 flex-col xl:sticky xl:top-[calc(var(--header-h,0px)_+_1rem)]">
            {state.steps.length > 0 ? (
              <Suspense
                fallback={
                  <div className="hud flex h-[256px] items-center justify-center border-beam/40 font-mono text-xs text-dim">
                    Loading graph…
                  </div>
                }
              >
                <StepGraph steps={state.steps} status={state.status} />
              </Suspense>
            ) : (
              <AgentFlowPlaceholder waiting={replayCued} />
            )}
          </div>
        )}

        <main className="min-w-0 space-y-4 md:space-y-8" aria-label="Agent reasoning chain">
          <TracePanel
            steps={state.steps}
            status={state.status}
            iteration={state.iteration}
            maxIterations={state.maxIterations}
            totalMs={state.totalMs}
            selfCorrections={state.selfCorrections}
            model={state.model || selectedModel}
            pulsedStepId={pulsedStepId}
            errorMessage={state.errorMessage}
            onJumpToStep={(stepId) => triggerStepPulse(stepId)}
            showStepStrip={!isWide}
            passIds={passIds}
            onOpenPass={openPass}
            idleContent={
              replayCued && loadedReplay ? (
                <div className="flex flex-col items-center gap-3 py-6 text-center">
                  <button
                    type="button"
                    onClick={() => void playReplay(loadedReplay)}
                    className="btn btn-primary min-h-12 px-6 font-display text-sm uppercase tracking-[0.16em]"
                  >
                    ▶ Watch the agent solve it
                  </button>
                  <p className="max-w-md text-xs text-mute">
                    Plays the recorded run step by step: each thought, tool
                    call and result.{' '}
                    <button
                      type="button"
                      onClick={() => void playReplay(loadedReplay, 'instant')}
                      className="text-beam underline decoration-beam/50 underline-offset-2 hover:text-white"
                    >
                      Or skip to the result
                    </button>
                  </p>
                </div>
              ) : undefined
            }
          />

          <BareLlmDiff
            visible={
              state.bareResult !== null ||
              (state.mode === 'live' &&
                state.status === 'running' &&
                state.compareBareLlm)
            }
            mode={state.mode}
            bareResult={state.bareResult}
            model={state.model || selectedModel}
            tle={state.tle}
            passes={state.passes}
            weather={state.weather}
            score={state.score}
            status={state.status}
          />
        </main>
      </div>

      {/* Results, after the answer: the pass list and its charts on the left,
          the globe and sky dome it drives on the right, on screen together. */}
      <section
        id="instruments"
        className="paper grid grid-cols-1 items-start gap-4 px-5 pb-6 md:gap-8 md:px-10 md:pb-8 xl:grid-cols-2"
        aria-label="Orbital instruments"
      >
        <div className="min-w-0 space-y-4 md:space-y-8">
          <PassCards
            key={`passes-${state.runId ?? 'idle'}`}
            passes={state.passes}
            weather={state.weather}
            score={state.score}
            status={state.status}
            selectedPassId={selectedPass?.pass_id ?? null}
            onSelectPass={(passId) => {
              dispatch({ type: 'SELECT_PASS', passId });
              // Pulse the scoring step without scrolling: it sits above, and
              // scrolling to it would push the globe and sky dome off screen.
              triggerStepPulse(state.scoreStepId, false);
            }}
          />

          {(state.passes !== null || state.weather !== null) && (
            <CloudDopplerSvg
              key={`doppler-${state.runId ?? 'idle'}`}
              passes={state.passes}
              selectedPass={selectedPass}
              weather={state.weather}
              score={state.score}
            />
          )}
        </div>

        <div className="min-w-0 space-y-2">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:gap-8">
            <GlobePanel
              mode={state.mode}
              location={state.location}
              passes={state.passes}
              selectedPass={selectedPass}
              livePosition={isReplay ? null : livePos}
            />
            <SkyDomeSvg selectedPass={selectedPass} />
          </div>
          {selectedPass && (
            <p className="font-mono text-xs font-medium text-beam">
              Selected: {selectedPass.pass_id} · {selectedPass.culmination_local}
            </p>
          )}
        </div>
      </section>

      {/* Every Gemini call, prompt and reply, full width at the bottom of the
          page. Runs recorded before these events existed have none. */}
      {state.llmCalls.length > 0 && (
        <div className="px-5 pb-6 md:px-10 md:pb-8">
          <LlmIoPanel calls={state.llmCalls} status={state.status} />
        </div>
      )}
      </div>

      {explainerOpen && (
        <ExplainerPage
          onClose={closeExplainer}
          isStaticReplay={IS_STATIC_REPLAY}
          isRunning={isRunning}
          presets={presets}
          presetsLoaded={presetsLoaded}
          savedRuns={savedRuns}
          featuredReplayRun={featuredStaticRun}
          onRunPreset={(preset) => {
            consoleScrollRef.current = 0;
            closeExplainer();
            setPromptInput(preset.prompt);
            setActivePresetId(preset.preset_id);
            void handleStartMission(preset.prompt, preset.preset_id);
          }}
          onMotionPausedChange={setExplainerMotionPaused}
          onWatchReplay={(runId) => {
            // Consume initial auto-replay before closing so the chosen recording sticks.
            autoReplayStartedRef.current = true;
            consoleScrollRef.current = 0;
            closeExplainer();
            void handleReplayRun(runId);
          }}
        />
      )}

      <AlertsPanel
        open={alertsOpen}
        onClose={() => setAlertsOpen(false)}
        rules={rules}
        deliveries={deliveries}
        settings={notifSettings}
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

      <ExportDialog
        open={exportOpen}
        runId={state.runId}
        onClose={() => setExportOpen(false)}
      />

    </div>
  );
}
