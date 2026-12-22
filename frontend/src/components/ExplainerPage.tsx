import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PresetItem, RunSummary } from '../types';
import { AgentLoopVisual, SelfCorrectionStrip } from './explainer/AgentLoopVisual';
import { PresetGlyph, WHY_GLYPHS } from './explainer/Glyphs';
import { HeroPassSky } from './explainer/HeroPassSky';
import { MotionPausedContext, usePrefersReducedMotion } from './explainer/motion';
import { TOOLS, ToolsVisual } from './explainer/ToolsVisual';
import { WhyToolsVisual } from './explainer/WhyToolsVisual';
import './explainer/explainer.css';

interface ExplainerPageProps {
  onClose: () => void;
  isStaticReplay: boolean;
  isRunning: boolean;
  presets: PresetItem[];
  presetsLoaded: boolean;
  savedRuns: RunSummary[];
  onRunPreset: (preset: PresetItem) => void;
  onWatchReplay: (runId: string) => void;
  featuredReplayRun: RunSummary | null;
  /** Told when the reader pauses or resumes motion, so the page backdrop can follow */
  onMotionPausedChange?: (paused: boolean) => void;
}

/** Plain-language summaries of the loop, shown under its diagram. */
const LOOP_PLAIN = [
  { title: 'Question', term: 'Start', body: 'The clock freezes at the start, so every step uses the same “now”.' },
  { title: 'Think', term: 'Thought', body: 'The AI decides what it needs next and which tool to ask.' },
  { title: 'Act', term: 'Action', body: 'A Python tool does the real work: orbit math, a weather lookup, or saving a reminder.' },
  { title: 'Read', term: 'Observation', body: 'The tool sends back a short, labeled result like pass_1, and the AI thinks again.' },
  { title: 'Answer', term: 'Final answer', body: 'When it has enough, the AI writes the answer and cites the steps it relied on.' },
];

/** The technical version of the loop, kept under "Under the hood". */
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

const WHY_CARDS = [
  {
    title: 'Orbital Math & Shadow',
    plain:
      'You can only see the ISS when your sky is dark but the station is still lit by the Sun, like a plane catching the last light after sunset. Working that out takes precise orbit and shadow calculations.',
    tech: 'Predicting when the ISS rises above 15°, whether it is sunlit or in Earth’s shadow, and its RF Doppler shift requires SGP4 propagation and 3D Sun-Earth geometry.',
  },
  {
    title: 'Live External Data',
    plain:
      "The station's orbit changes a little every day, and clouds change every hour. The answer needs fresh data from the internet, not memory.",
    tech: 'Orbits drift daily and skies change hourly. Tools fetch current CelesTrak orbital elements (TLEs), Open-Meteo hourly cloud forecasts, and NOAA geomagnetic Kp readings.',
  },
  {
    title: 'Persistent Actions',
    plain:
      'A chat reply ends once the text appears. SkyWatch can also set a reminder that keeps watching the sky for you after the answer is done.',
    tech: 'A stateless chat response ends once text is printed. SkyWatch can arm SQLite alert rules monitored by a background Python watcher (disabled on the read-only replay site).',
  },
];

const PRESET_CONCEPTS: Record<
  string,
  { badge: string; plain: string; summary: string; liveNote?: string }
> = {
  'iss-optical-pune': {
    badge: 'Full multi-tool chain',
    plain:
      'Uses all the tools step by step to find Pune, get the orbit, predict passes, check clouds, and rank the passes. It can also show the same question answered without tools.',
    summary:
      'Chains geocoding, orbital TLE lookup, SGP4 pass prediction, hourly cloud cover, and optical scoring (plus tool vs. no-tools comparison when recorded).',
  },
  'iss-radio-doppler': {
    badge: 'Selective tool use',
    plain:
      "Recognizes that a radio listener doesn't care about clouds, so it skips the weather check. It calculates how the 145.8 MHz signal shifts as the ISS flies over.",
    summary:
      'Recognizes a radio downlink request, skips unnecessary cloud weather lookups, and computes the 145.8 MHz Doppler shift curve.',
  },
  'strict-cloud-recovery': {
    badge: 'Constraint honesty',
    plain:
      'Applies very strict limits on height in the sky and clouds. It explains why no pass qualified instead of inventing one or quietly loosening the limits.',
    summary:
      'Applies strict elevation and cloud limits and explains why zero passes qualified instead of fabricating a pass or silently relaxing filters.',
  },
  'pass-countdown-alert': {
    badge: 'Self-correction & alerts',
    plain:
      'Corrects its own mistakes along the way, with 3 fixes in the recorded run. It also sets a reminder that the app watches for you.',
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

const SECTIONS = [
  { id: 'h-why-tools', label: 'Why tools' },
  { id: 'h-loop', label: 'ReAct loop' },
  { id: 'h-tools', label: 'The 6 tools' },
  { id: 'h-demos', label: 'Try it' },
];

const PAGE_TITLE = 'How It Works · SkyWatch';

/** Collapsible technical detail under a section's plain-language visual. */
function UnderTheHood({ children }: { children: ReactNode }) {
  return (
    <details className="trace-details border border-line bg-void/50 px-3.5 py-2.5">
      <summary className="font-mono text-[11.5px] font-semibold uppercase tracking-[0.12em] text-beam">
        Under the hood
      </summary>
      <div className="mt-3 space-y-3">{children}</div>
    </details>
  );
}

/** Full page (shown at `#how-it-works` in place of Mission Control) explaining
 *  SkyWatch's purpose and Python ReAct agent loop through animated diagrams
 *  that follow one recorded run. Mission Control stays mounted but hidden,
 *  so the globe and any live run keep going. */
export function ExplainerPage({
  onClose,
  isStaticReplay,
  isRunning,
  presets,
  presetsLoaded,
  savedRuns,
  onRunPreset,
  onWatchReplay,
  featuredReplayRun,
  onMotionPausedChange,
}: ExplainerPageProps) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const [motionPaused, setMotionPaused] = useState(false);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    onMotionPausedChange?.(motionPaused);
  }, [motionPaused, onMotionPausedChange]);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
    const prevTitle = document.title;
    document.title = PAGE_TITLE;
    return () => {
      document.title = prevTitle;
    };
  }, []);

  const primaryPreset = presets[0] ?? null;

  return (
    <MotionPausedContext.Provider value={motionPaused}>
      <article
        aria-labelledby="h-explainer"
        className="frost mx-auto w-full max-w-[1120px] px-5 pb-12 text-body"
      >
        {/* Sticky page bar: sits below the pinned app header (md+). In-page
            links scroll instead of changing the hash, which would leave the page. */}
        <div className="frost-float sticky top-0 z-20 -mx-5 flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3 md:top-[var(--header-h,0px)]">
          <button
            type="button"
            onClick={onClose}
            className="btn min-h-9 px-3.5"
          >
            ← Back to Mission Control
          </button>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <nav aria-label="On this page" className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {SECTIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() =>
                    document.getElementById(s.id)?.scrollIntoView({ block: 'start' })
                  }
                  className="cursor-pointer font-mono text-xs text-mute underline-offset-2 hover:text-beam hover:underline"
                >
                  {s.label}
                </button>
              ))}
            </nav>
            {!reducedMotion && (
              <button
                type="button"
                onClick={() => setMotionPaused((p) => !p)}
                className="btn min-h-8 px-2.5 text-xs"
              >
                <span aria-hidden="true">{motionPaused ? '▶' : '❚❚'}</span>
                <span>
                  {motionPaused ? 'Play' : 'Pause'}
                  <span className="hidden sm:inline"> animations</span>
                </span>
              </button>
            )}
          </div>
        </div>

        <div className="space-y-12 pt-6">
          {/* 1. Hero */}
          <section className="space-y-4 border-b border-line pb-10">
            <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
              <div className="space-y-3">
                <h1
                  ref={headingRef}
                  id="h-explainer"
                  tabIndex={-1}
                  className="font-display text-2xl font-bold uppercase tracking-[0.1em] text-white focus:outline-none sm:text-3xl"
                >
                  SkyWatch: A Basic Python{' '}
                  <span className="text-beam">Agentic AI Loop</span> in Action
                </h1>
                <p className="max-w-[62ch] text-[14.5px] leading-relaxed text-body">
                  SkyWatch answers one kind of question: &ldquo;When can I see a
                  satellite from where I live?&rdquo; Because an AI model alone
                  cannot do orbit math or check tonight&apos;s clouds, SkyWatch
                  gives it a small set of real tools to choose from, step by step.
                </p>
                <p className="max-w-[62ch] text-[14.5px] leading-relaxed text-body">
                  Every step appears on screen, so you can watch the AI think,
                  act, check its work, and fix its mistakes. Throughout this page,
                  we follow one recorded question, in plain words:{' '}
                  <strong className="text-white">
                    &ldquo;Can I see the International Space Station (ISS) from
                    Pune in the next 3 days?&rdquo;
                  </strong>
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
              </div>
              <HeroPassSky />
            </div>
            <UnderTheHood>
              <p className="max-w-[80ch] text-xs leading-relaxed text-mute">
                SkyWatch was built to demonstrate how a small, transparent Python
                agent loop combines an LLM with real deterministic tools.
                Satellite pass prediction is an ideal test case: a standalone
                language model cannot compute orbital mechanics, Earth&apos;s
                shadow, or hourly cloud forecasts—so every tool call and
                self-correction in the console makes the value of agentic tool
                use immediately visible.
              </p>
            </UnderTheHood>
          </section>

          {/* 2. Why a bare LLM fails */}
          <section aria-labelledby="h-why-tools" className="space-y-4">
            <div className="space-y-1.5">
              <h2 id="h-why-tools" className="scroll-mt-32 md:scroll-mt-20 hud-title text-sig-warn">
                Why a Standalone LLM Cannot Do This Alone
              </h2>
              <p className="max-w-[80ch] text-[13.5px] leading-relaxed text-body">
                A chatbot answers from what it remembered during training—it
                cannot calculate where a satellite will be, know today&apos;s
                weather, or remind you later. Asked about the ISS over Pune, a
                chatbot with no tools only suggested checking a tracking website.
              </p>
            </div>
            <WhyToolsVisual />
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {WHY_CARDS.map((c, i) => {
                const G = WHY_GLYPHS[i];
                return (
                  <div key={c.title} className="flex gap-3 border border-line bg-void/70 p-3.5">
                    <G />
                    <div>
                      <h3 className="font-mono text-xs font-bold uppercase tracking-[0.1em] text-white">
                        {c.title}
                      </h3>
                      <p className="mt-1.5 text-xs leading-relaxed text-mute">{c.plain}</p>
                    </div>
                  </div>
                );
              })}
            </div>
            <UnderTheHood>
              <ul className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {WHY_CARDS.map((c) => (
                  <li key={c.title} className="text-xs leading-relaxed text-mute">
                    <strong className="block font-mono text-[11px] uppercase tracking-[0.1em] text-ink">
                      {c.title}
                    </strong>
                    {c.tech}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-mute">
                Use the console&apos;s{' '}
                <span className="text-body">
                  Same Question: Without Tools vs. With Tools
                </span>{' '}
                panel to see this contrast side by side on recorded or live runs.
              </p>
            </UnderTheHood>
          </section>

          {/* 3. Inside the Python Agent Loop */}
          <section
            aria-labelledby="h-loop"
            className="-mx-5 space-y-4 border-y-2 border-beam/50 bg-beam/[0.04] px-5 py-8"
          >
            <div className="space-y-2.5 border-l-4 border-beam pl-4">
              <p className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-beam/80">
                The core idea of this page
              </p>
              <h2
                id="h-loop"
                className="scroll-mt-32 md:scroll-mt-20 font-display text-xl font-bold uppercase tracking-[0.1em] text-white sm:text-2xl"
              >
                Inside the Python Agent Loop{' '}
                <span className="normal-case text-beam">(ReAct)</span>
              </h2>
              <p className="max-w-[80ch] text-[14.5px] leading-relaxed text-body">
                <strong className="text-white">ReAct</strong> stands for{' '}
                <strong className="text-white">Reason + Act</strong>. Instead of
                answering in one go, the AI works in a loop: it thinks about
                what it needs (<em>Thought</em>), asks a Python tool to do it
                (<em>Action</em>), reads the result (<em>Observation</em>), and
                goes round again until it has enough to answer.
              </p>
              <p className="max-w-[80ch] text-[14.5px] leading-relaxed text-body">
                Python runs the loop, not the AI. It allows at most 12 rounds
                and keeps the last one for the answer. The AI is told to take
                every number from a tool, and its answer cites the steps those
                numbers came from.
              </p>
            </div>

            <AgentLoopVisual />

            <ol className="grid grid-cols-1 gap-2 sm:grid-cols-5">
              {LOOP_PLAIN.map((s, i) => (
                <li key={s.title} className="border-t-2 border-t-beam/70 bg-void/50 px-3 py-2.5">
                  <span className="font-mono text-xs font-bold text-beam">
                    {i + 1} · {s.title}
                  </span>
                  <span className="ml-1.5 font-mono text-[10.5px] text-dim">{s.term}</span>
                  <p className="mt-1 text-[12.5px] leading-snug text-body">{s.body}</p>
                </li>
              ))}
            </ol>

            <div className="border border-sig-fix/40 bg-sig-fix/5 p-3.5">
              <div className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-sig-fix">
                Retry &amp; Self-Correction Branch
              </div>
              <p className="mt-1.5 max-w-[80ch] text-xs leading-relaxed text-body">
                When a tool cannot do what was asked, it explains why and
                suggests a fix—for example, after &ldquo;ISS&rdquo; matched 18
                objects, the AI picked &ldquo;ISS (ZARYA)&rdquo;, the station
                itself, and tried again. If nothing meets your limits, the AI says
                so instead of quietly loosening them.
              </p>
              <div className="mt-3">
                <SelfCorrectionStrip />
              </div>
              <p className="mt-2 font-mono text-[10.5px] text-dim">
                From another recorded run of the same Pune question.
              </p>
            </div>

            <UnderTheHood>
              <p className="text-xs text-mute">
                Implemented in{' '}
                <code className="font-mono text-ink">backend/app/agent/loop.py</code>{' '}
                as a bounded multi-turn JSON loop (up to 12 iterations).
              </p>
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
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="border border-sig-fix/40 bg-sig-fix/5 p-3.5 text-xs leading-relaxed">
                  <div className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-sig-fix">
                    Error codes and recovery hints
                  </div>
                  <p className="mt-1.5 text-body">
                    When a tool returns a structured error—like{' '}
                    <code className="font-mono text-sig-warn">AMBIGUOUS_TARGET</code>{' '}
                    (&ldquo;ISS&rdquo; matches multiple objects) or{' '}
                    <code className="font-mono text-sig-warn">
                      NO_QUALIFYING_PASSES
                    </code>
                    —Python sends the error code and recovery hint back to the
                    model. On the next turn the agent adjusts its arguments (or
                    reports why no pass matched) without crashing or guessing.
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
                frozen run clock, last round reserved for the answer,
                duplicate-call prevention, citations to unfinished steps
                dropped, no silent constraint relaxation, server-only
                notification secrets. Optical visibility
                indicates potential visibility based on geometry, darkness, and
                clouds (brightness is not modelled); Doppler shift is a first-order
                estimate; NOAA Kp is the latest observed 3-hour index.
              </p>
            </UnderTheHood>
          </section>

          {/* 4. The 6 Custom Python Tools */}
          <section aria-labelledby="h-tools" className="space-y-4">
            <div className="space-y-1.5">
              <h2 id="h-tools" className="scroll-mt-32 md:scroll-mt-20 hud-title">
                The 6 Custom Python Tools
              </h2>
              <p className="max-w-[80ch] text-[13.5px] leading-relaxed text-body">
                Each tool does one job well and hands its result to the next,
                like stations on an assembly line.
              </p>
            </div>
            <ToolsVisual />
            <UnderTheHood>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-line font-mono text-[11px] uppercase tracking-[0.1em] text-dim">
                      <th className="py-1.5 pr-3 font-semibold">Tool</th>
                      <th className="py-1.5 pr-3 font-semibold">Result ID</th>
                      <th className="py-1.5 pr-3 font-semibold">Data source</th>
                      <th className="py-1.5 font-semibold">What it does</th>
                    </tr>
                  </thead>
                  <tbody>
                    {TOOLS.map((t) => (
                      <tr key={t.tool} className="border-b border-line/50 align-top">
                        <td className="py-2 pr-3 font-mono text-[11px] text-ink">{t.tool}</td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-beam">{t.artifact}</td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-dim">{t.source}</td>
                        <td className="py-2 leading-relaxed text-mute">{t.desc}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </UnderTheHood>
          </section>

          {/* 5. Guided Examples */}
          <section aria-labelledby="h-demos" className="space-y-4">
            <div className="space-y-1.5">
              <h2 id="h-demos" className="scroll-mt-32 md:scroll-mt-20 hud-title">
                What to Try First
              </h2>
              <p className="max-w-[80ch] text-[13.5px] leading-relaxed text-body">
                Pick an example. Each one shows a different skill of the agent,
                from linking all the tools together to honestly reporting that
                nothing qualified.{' '}
                {isStaticReplay
                  ? 'Selecting one plays its recorded step-by-step replay in Mission Control.'
                  : 'Clicking one runs the mission immediately.'}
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
                      <div className="flex gap-3">
                        <PresetGlyph presetId={p.preset_id} />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-[13.5px] font-semibold text-white">
                              {p.label}
                            </h3>
                            {meta && (
                              <span className="chip whitespace-normal border-edge text-beam">
                                {meta.badge}
                              </span>
                            )}
                          </div>
                          <p className="text-xs leading-relaxed text-mute">
                            {meta?.plain ?? p.hint}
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
            <p className="max-w-[80ch] border-l-2 border-sig-warn/60 pl-3 text-xs leading-relaxed text-mute">
              In the Pune example, the honest answer was &ldquo;no visible pass in
              the next 3 days&rdquo;—5 passes happen in daylight, and 4 happen
              while the station is in Earth&apos;s shadow. The AI said so instead
              of inventing a pass.
            </p>
            {presets.some((p) => PRESET_CONCEPTS[p.preset_id]) && (
              <UnderTheHood>
                <ul className="space-y-2">
                  {presets.map((p) => {
                    const meta = PRESET_CONCEPTS[p.preset_id];
                    if (!meta) return null;
                    return (
                      <li key={p.preset_id} className="text-xs leading-relaxed text-mute">
                        <strong className="text-ink">{p.label}:</strong> {meta.summary}
                      </li>
                    );
                  })}
                </ul>
              </UnderTheHood>
            )}
          </section>
        </div>
      </article>
    </MotionPausedContext.Provider>
  );
}
