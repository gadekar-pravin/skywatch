# SkyWatch UI Clarity Roadmap (Direction 1 + Explainer Page)

A focused roadmap to make SkyWatch immediately understandable to a first-time user through **plain-English copy, visual cues, a small set of top-layer `?` help tips, a step-graph legend, idle-state cleanup, and an in-app "How It Works" explainer page**—without restructuring the core 2-column Mission Control layout or changing the backend agent loop, SSE protocol, or `runReducer.ts`.

## Goals

- A first-time visitor understands what SkyWatch does—and why it exists (demonstrating a Python agentic AI loop with tool calling)—within seconds.
- Every section and chart states what it shows in plain, scientifically accurate English.
- Technical details (exact tool names, artifact IDs, raw JSON, security invariants, grading exports) remain intact for reviewers.
- Idle, loading, failed, no-match, and static-replay states all read cleanly without raw internal placeholders.
- An in-app explainer explains the Python ReAct loop, why a bare LLM fails on satellite prediction, and how the 6 tools work together, with working handoffs into live presets and saved replays.

## Out of Scope (Explicitly Deferred)

- Moving `MissionResult` (Final Answer) above the trace steps.
- Collapsing completed trace steps by default.
- Consolidating header controls into a "Run" dropdown menu.
- Adding an `Overview` / `Agent Inspector` mode switch.

## Settled Design Decisions

- **Default landing view:** Always land on **Mission Control** in both live and static replay builds (no first-visit redirect, no `localStorage`). Open the explainer from a **`How it works`** header button, a link inside the idle onboarding card / static replay note, or direct `#how-it-works` links.
- **Explainer container (`#how-it-works`):** Render `ExplainerPage` as a **full-screen `<dialog>`** reusing the existing `.hud-dialog` pattern (`AlertsPanel.tsx`, `ExportDialog.tsx`). Mission Control stays mounted and laid out underneath, so `GlobePanel` never loses its WebGL context/camera, `StepGraph` never needs hidden-container refits, `CloudDopplerSvg` keeps its `expanded` state, and native `Escape` + focus restoration come for free.
- **Hash routing guard:** Match strictly `window.location.hash === '#how-it-works'` so existing `#trace-<stepId>` and `#mission-result` jump anchors keep working. Listen to `hashchange` for Back/Forward; clear the hash via `history.replaceState` when closing. Do not use `href="#section"` anchors inside the explainer (use `scrollIntoView` buttons if needed).
- **Static replay handoff:** `RunSummary` (`frontend/src/types.ts`) and `runs.json` do not store `preset_id`. Match explainer demo cards (and replay picker labels) by `r.prompt.trim() === preset.prompt.trim()`, picking the newest `completed` run. Keeping each preset's `prompt` unchanged is a hard requirement; disable any demo card with no matching saved run instead of substituting another run.
- **Static replay landing run:** Defer static auto-replay while `#how-it-works` is open, and mark `autoReplayStartedRef.current = true` when launching a specific replay from the explainer so auto-replay cannot overwrite it. On normal static entry, prefer the newest completed run that matches a preset with scored passes (falling back to `savedRuns[0]`) so visitors do not land on an `UNSCORED` run.

---

## Slice 1: `InfoTip` Primitive, Idle Cleanup, Onboarding & Replay Picker

### 1.1 Top-Layer `?` Help Tip (`frontend/src/components/InfoTip.tsx`)

- **Implementation:** Use the native HTML Popover API (`popover="auto"`, supported in React 19) with a real `<button type="button">` trigger, unique `id`, `aria-label="About <topic>"`, and `getBoundingClientRect()` viewport-clamped positioning (`8px` margin) on toggle.
- **Why top-layer:** `aside` has `xl:overflow-y-auto` (`App.tsx`) and `PassCards` has `overflow-auto`, which clip standard `position: absolute` popovers.
- **Styling & a11y rules:**
  - Reset typography (`normal-case tracking-normal font-sans`) inside the popover so `.lbl` / `.hud-title` ancestors do not force uppercase mono text.
  - Never nest `InfoTip` inside a `<button>`, `<label>`, `role="status"`, or `aria-hidden="true"` container.
  - Cap dashboard `InfoTip`s at **5 panel-level tips**: `Space Weather (Kp)`, `Self-corrections`, `Upcoming Passes (Optical/Radio & Score)`, `Sky Dome orientation`, and `Cloud Cover & RF Doppler`.

### 1.2 Idle Cleanup & Full-Width Onboarding (`frontend/src/App.tsx`, `BareLlmDiff.tsx`, `CloudDopplerSvg.tsx`)

- **Onboarding strip:** Render full-width **directly below the Command Bar** (not inside `TracePanel`, which stacks below instruments on `< 1280px` due to `aside`'s `order-first`). Show only when `!IS_STATIC_REPLAY && state.status === 'idle' && state.steps.length === 0`, replacing the `"Ready · Select a preset…"` line in `TracePanel`.
  - Copy (no directional "on the right" phrasing since layout stacks below `xl`): *"SkyWatch shows how a Python AI agent uses tools to predict satellite passes. Pick an example above to run it, follow each step, then select a pass to see where to look."* + link **`How the Python agent works →`** (`#how-it-works`).
- **Static replay note (`App.tsx`):** Add a concise **`How it works →`** link right beside the existing read-only replay explanation, and display when the loaded recording was captured.
- **Fix `BareLlmDiff` visibility:** Render only when `state.bareResult !== null || (state.mode === 'live' && state.status === 'running' && compareBare)`. This hides the empty box while idle *and* fixes the bug where replaying a saved run without a baseline shows *"Enable 'Compare bare LLM' before starting a run"* while the toggle is visibly on.
- **Hide `CloudDopplerSvg` while idle:** Render only once `state.passes !== null || state.weather !== null`.
- **Preset click affordance (`App.tsx`):** Label the preset row `Quick examples (click to run)` and place `activePreset.hint` on its own line below the chips so it clearly describes the selected preset.

### 1.3 Readable Replay Picker (`frontend/src/App.tsx`)

- Currently `App.tsx` truncates replay dropdown labels to `r.prompt.slice(0, 28)`, making multiple Pune/Mumbai optical runs indistinguishable on the static replay site.
- When `r.prompt.trim()` matches a preset's `prompt`, render `{started_at} · {preset.label}`; for custom prompts, render a longer, cleaner slice.

---

## Slice 2: Plain-English Console Pass (Copy, Badges, Step Graph & Charts)

### 2.1 Presets & Docs Sync (`backend/app/agent/prompts.py`, `README.md`)

Keep `preset_id` and `prompt` untouched; update display `label` and `hint` in `prompts.py` and sync the 4 quoted preset names in `README.md`:

| `preset_id` | Proposed label | Proposed hint |
| --- | --- | --- |
| `iss-optical-pune` | `Best naked-eye ISS pass (Pune)` | `Checks dark sky, sunlit orbit & live clouds` |
| `iss-radio-doppler` | `ISS radio pass & Doppler (145.8 MHz)` | `Best radio pass by elevation & duration + Doppler shift (works day or night)` |
| `strict-cloud-recovery` | `Strict sky filter (>65° & <5% cloud)` | `Shows how the agent reports why no pass qualified instead of guessing` |
| `pass-countdown-alert` | `Best ISS pass + 15-min reminder` | `Finds the top pass and arms a persistent countdown alert` |

> Static rebuild caveat: `export_static_replays.py` wipes `frontend/dist-replay/data/` and re-exports runs from the local SQLite database via a running backend. Run both `npm run build:replay` and `export_static_replays.py` together when refreshing the published replay site.

### 2.2 Header (`frontend/src/App.tsx`)

- Rename `NOAA Kp` to **`Space Weather (Kp)`** with one `InfoTip`: *"Observed planetary geomagnetic activity (0–9). Values 5+ indicate storms that can disrupt radio signals and trigger auroras."* Replace `"standby"` with `"loading…"` / `"—"`.
- Keep plain `title` hints on `UTC`, `Compare bare LLM`, and `Export grading bundle` (no extra `?` icons in the header).

### 2.3 Step Graph & Reasoning Trace (`stepLook.ts`, `StepGraph.tsx`, `TracePanel.tsx`, `MissionResult.tsx`)

- **Short human titles (≤ 18 chars so they fit `150px` `StepGraph` nodes without truncating):**
  - `geocode_location` → `Find location`
  - `resolve_and_fetch_tle` → `Get orbit (TLE)`
  - `predict_satellite_passes` → `Predict passes`
  - `get_sky_weather_and_space_weather` → `Check weather`
  - `score_viewing_windows` → `Rank passes`
  - `create_sky_alert` → `Arm alert`
  - Keep exact snake_case `toolName` in `Action`, `title`, and `aria-label` (do not duplicate it beside the step heading since `Action` already shows it in bold).
- **Clear status for zero-match results (`stepLook.ts`):** Add `stepStatusLabel(step)` so amber `NO_QUALIFYING_PASSES` chips read **`NO MATCH`** instead of **`ERROR`**.
- **Step Graph legend (`StepGraph.tsx`):** Place a compact header/legend strip **above/outside** the `h-[220px]` `<ReactFlow>` canvas (raising the Suspense fallback height in `App.tsx` to match):
  - Title: **`Agent Flow`** · *"Click any step to jump to its details"*
  - Key matching handles & colors: Grey = **Next step** · Cyan (top) = **Data passed** (`geo_1`, `pass_1`) · Dashed red (bottom) = **Retry** · Dashed purple (bottom) = **Cited in answer**.
- **Self-corrections tip (`TracePanel.tsx`):** Place one `InfoTip` next to the `Self-corrections` label (outside `role="status"`): *"Times a tool failed and a later retry of that tool succeeded."*
- **Evidence pills (`MissionResult.tsx`):** Rename `Evidence` to **`Verified by steps`** and include the human step title on each pill or its `title` (e.g., `[03 · Predict passes]`).

### 2.4 Passes Table (`frontend/src/components/PassCards.tsx`)

- Unify idle and active heading to **`Upcoming Passes`**, and handle completed-without-passes / failed runs cleanly instead of always asking users to start a mission.
- Add 1-line helper: *"Click any pass to plot it on the globe and sky map."*
- Add one header `InfoTip` covering **Optical vs. Radio mode** and **Score**: *"Optical requires a dark sky, sunlit satellite, and low clouds. Radio ranks passes by elevation and duration and works day or night through clouds."*
- Fit column headers to the fixed grid tracks (widen `Elev.` / `Dur.` / `Clouds` tracks slightly if needed so nothing wraps or overflows):
  - `Rank`, `Pass`, `Peak time (local)`, `Elev.`, `Dur.`, `Clouds`, `Score`.
- Clarify badges without nesting interactive elements inside row buttons:
  - `CLIPPED`: add clear tooltip/note (*"Pass started or ended outside the search window"*).
  - `UNSCORED`: show `Scoring…` while `status === 'running'`, or `Not ranked` when finished with `score === null` alongside a 1-line banner *"No pass met the filter limits, so none were ranked."*
  - `FILTERED`: render the short filter reason inline on filtered rows (not only after clicking), so touch and keyboard users see immediately why a pass was excluded.

### 2.5 Orbital Globe & Sky Dome (`GlobePanel.tsx`, `SkyDomeSvg.tsx`)

Keep both side-by-side cards (~250px wide at `xl`) vertically aligned—avoid 2–3 line prose subtitles inside the cards:

- **Globe (`GlobePanel.tsx`):**
  - Compact hint (`Drag · zoom`) in the header/footer instead of a wrapping subtitle.
  - Legend: **`Current satellite`** (hidden in replay/static mode where no live point is drawn), **`Selected pass`**, **`Viewing location`**, and dashed grey **`Orbit track`** (currently drawn on the globe but missing from the legend).
- **Sky Dome (`SkyDomeSvg.tsx`):**
  - Add a small `0°` label on the outer horizon ring directly in the SVG (`SkyDomeSvg.tsx` currently skips `el === 0`).
  - Header `InfoTip`: *"Sky map looking straight up: outer ring is the horizon (0°), center is overhead (90°). Hold the map above your head with N pointing north; east is then on your left, as in the real sky."*
  - Visible SVG markers: **`Rise`** and **`Set`** (replacing raw `AOS` / `LOS`).
  - Legend: **`Sunlit (in sunlight)`** vs. **`Eclipsed (in shadow)`** (brightness is not modelled).
  - Short idle SVG text (≤ 26 chars to fit inside the horizon circle): `"Run a mission for sky path"`.

### 2.6 Cloud Cover & RF Doppler (`CloudDopplerSvg.tsx`)

- Add one header `InfoTip`: *"Hourly cloud forecast (in UTC; pass table times are local) and radio Doppler frequency shift when a downlink frequency is requested."*
- Fix header badge fallback: only show `Open-Meteo UTC` when `hourly.length > 0` (not on radio-only runs where weather was skipped).
- Render charts strictly by **available data** (`hourly.length > 0` and `curve.length >= 2`) using two stacked `<svg>` blocks (`440×138` cloud chart; `440×126` Doppler chart) so no empty half-canvas is shown.
- Auto-expand the panel when `selectedPass?.doppler` arrives so radio Doppler missions display the curve without requiring an extra click on `Show`.
- Replace `AOS / CA / LOS` axis text with **`Rise / Closest / Set`**, and replace raw tool placeholders with plain English (*"Cloud forecast not loaded for this run"*, *"Available on radio missions with a downlink frequency"*).

### 2.7 Bare LLM Comparison & Alerts Drawer (`BareLlmDiff.tsx`, `AlertsPanel.tsx`)

- **`BareLlmDiff.tsx`:**
  - Heading: **`Same Question: Without Tools vs. With Tools`**.
  - 1-line subtitle (non-directional): *"Compare the same AI answering without orbit or weather tools against SkyWatch's top-ranked pass from tool results."*
  - Chips: **`AI Without Tools`** and **`SkyWatch (Live Tools)`** (or **`SkyWatch (Recorded Tools)`** in replay mode).
  - Handle finished-without-passes states cleanly instead of leaving `"Awaiting SGP4 & weather tool results…"` stuck on screen.
- **`AlertsPanel.tsx`:**
  - Map `rule_type` to readable titles: `Pass countdown reminder`, `Overhead proximity alert`, `Space weather (Kp) alert`.
  - Replace `"Run preset 4"` with `"Try the pass-reminder example or ask the agent to set an alert"`.
  - Label push config **`Push notifications (ntfy.sh topic)`** with plain-English security note preserved: *"Optional: enter a topic name for phone/desktop alerts — stored on the server, never sent to the AI."*

---

## Slice 3: In-App "How It Works" Explainer Dialog (`#how-it-works`)

### Delivery & State Safety (`frontend/src/components/ExplainerPage.tsx`, `App.tsx`)

- Full-screen `<dialog>` matching `.hud-dialog` styling, opened via the **`How it works`** header button, idle onboarding link, or `#how-it-works` URL hash.
- Move focus to the dialog heading on open; restore focus cleanly on close.
- Guard live demo buttons with `isRunning`; use explicit **`Run example`** (live) vs. **`Watch replay`** (static) button text. Note on the alert card that running it live may arm a persistent reminder.

### 5 Concise Sections

1. **Hero — What SkyWatch Is & Why It Exists:** Explains that SkyWatch demonstrates a basic Python agentic AI loop (ReAct + tool calling) applied to real-time satellite tracking. Primary CTAs: **Open Mission Control** and **Watch a Replay Run** (or run Preset 1).
2. **Why a Bare LLM Fails Here:** 3 compact cards — **Orbital math** (SGP4 + Earth's shadow), **Live data** (CelesTrak TLEs + Open-Meteo clouds), and **Persistent actions** (background countdown watcher) — linking directly to the comparison panel.
3. **Inside the Python Agent Loop:** Responsive HTML step-flow diagram (accessible on desktop and 375px mobile, with a retry branch) showing `backend/app/agent/loop.py`:
   - `Prompt` → `Gemini JSON { thought, tool_name, tool_arguments }` → `Python validates & runs tool` → `Artifact (geo_1, pass_1) or structured error + hint` → `Observation appended` → `Final answer + verified evidence_refs`.
   - Concise worked trace example defining **Thought**, **Action**, **Observation**, **Artifact chaining**, **Visible self-correction**, plus guardrails (frozen run clock, duplicate-call guard, no silent constraint relaxation) and a 1-line scientific caveat footer (optical geometry vs. visual brightness; first-order Doppler; observed 3h Kp).
4. **The 6 Custom Python Tools:** 2×3 card grid (`Find location`, `Get orbit (TLE)`, `Predict passes`, `Check weather`, `Rank passes`, `Arm alert`) with backing data sources (`Open-Meteo`, `CelesTrak`, `Skyfield/SGP4`, `NOAA SWPC`, `SQLite`) and artifact IDs.
5. **What to Try First (4 Guided Demo Cards):**
   - **Best naked-eye ISS pass (Pune):** Multi-tool optical pipeline + tool vs. no-tools comparison (when baseline is present).
   - **ISS radio pass & Doppler (145.8 MHz):** Selective tool use (skips weather because radio ignores clouds/daylight) + Doppler curve.
   - **Strict sky filter (>65° & <5% cloud):** Constraint honesty (reports why zero passes qualified without silently relaxing limits).
   - **Best ISS pass + 15-min reminder:** Can trigger up to 3 self-corrections (all 3 captured in the recorded alert run) and arms a countdown watcher.

---

## Files Touched

| File | Changes |
| --- | --- |
| `frontend/src/components/InfoTip.tsx` *(new)* | Top-layer `popover="auto"` `?` disclosure with viewport clamping |
| `frontend/src/components/ExplainerPage.tsx` *(new)* | Full-screen `<dialog>` "How It Works" page (5 sections + responsive loop flow + live/replay handoff) |
| `frontend/src/index.css` | Popover typography reset & `.hud-dialog` full-screen helper if needed |
| `frontend/src/App.tsx` | Full-width idle onboarding strip, `#how-it-works` dialog toggle, readable replay picker, static landing run selection, `BareLlmDiff` & `CloudDopplerSvg` visibility fixes, header `Space Weather (Kp)` & `How it works` button, preset hint placement |
| `frontend/src/components/stepLook.ts` | Short `stepHumanTitle()` (≤ 18 chars) & `stepStatusLabel()` (`NO MATCH` for `NO_QUALIFYING_PASSES`) |
| `frontend/src/components/StepGraph.tsx` | Legend header above `h-[220px]` canvas, short node titles |
| `frontend/src/components/TracePanel.tsx` | Human step titles, `Self-corrections` `InfoTip`, cleaner idle state |
| `frontend/src/components/MissionResult.tsx` | `Verified by steps` label + human step names on evidence pills |
| `frontend/src/components/PassCards.tsx` | Unified title, click hint, Optical/Radio `InfoTip`, fitted column labels, inline filter reasons, `CLIPPED` / `Not ranked` clarity |
| `frontend/src/components/GlobePanel.tsx` | `Drag · zoom` hint, accurate legend (hide live dot in replay, add `Orbit track`) |
| `frontend/src/components/SkyDomeSvg.tsx` | `0°` horizon ring label, accurate orientation `InfoTip`, `Rise`/`Set` markers, `Sunlit (in sunlight)` legend, ≤ 26 char idle text |
| `frontend/src/components/CloudDopplerSvg.tsx` | Data-driven stacked cloud & Doppler SVGs, UTC vs. local `InfoTip`, `Rise / Closest / Set`, auto-expand on Doppler, clean placeholders |
| `frontend/src/components/BareLlmDiff.tsx` | Calmer heading, non-directional subtitle, replay-aware chips, finished-without-passes state |
| `frontend/src/components/AlertsPanel.tsx` | Readable rule names, plain push copy preserving security invariant, cleaner empty-state text |
| `backend/app/agent/prompts.py` | Plain-English preset `label` and `hint` (unchanged `preset_id` and `prompt`) |
| `README.md` | Sync the 4 quoted preset labels in the demo runbook |

---

## Verification Checklist

1. **Automated checks:**
   - Frontend: `cd frontend && npm run typecheck && npm run build && npm run build:replay`
   - Backend: `cd backend && uv run pytest -v && uv run ruff check .`
   - Static replay export (only when refreshing published replay data, with backend running):
     ```sh
     (cd frontend && npm run build:replay)
     (cd backend && uv run python scripts/export_static_replays.py ../frontend/dist-replay)
     ```
2. **Manual UI verification (desktop `xl` + `375px` mobile, live & static replay):**
   - **Idle live view:** Full-width onboarding strip visible above instruments on mobile and desktop; no empty `BareLlmDiff` or `CloudDopplerSvg`; plain Sky Dome placeholder fits inside horizon ring.
   - **Live runs (optical + radio + strict filter):** `NO MATCH` renders on `NO_QUALIFYING_PASSES`; Step Graph nodes do not truncate; legend sits cleanly above canvas; Doppler chart auto-expands on radio run without an empty cloud half; pass table columns do not overflow.
   - **Mid-run `#how-it-works` navigation:** Open explainer mid-run, close via `Escape` and browser Back, then click `#trace-*` and `#mission-result` anchors—confirm the active stream continues, WebGL globe keeps its rotation, and Step Graph stays fitted.
   - **Direct `#how-it-works` static entry:** Open `#how-it-works` directly on the static build, click a non-latest demo card, confirm that exact matching recording plays (not overwritten by auto-replay), and verify unavailable cards disable cleanly.
   - **Popover clipping & keyboard a11y:** Open every `?` `InfoTip` (especially inside the sticky `aside`) at `375px` and `xl`—verify no clipping, `Escape` / outside-click dismissal, and intact focus order.
