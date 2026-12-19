# SkyWatch UI suggestions

Suggestions only. No code has been changed. They are based on the screenshot and a read of `frontend/src/App.tsx`, `index.css` and the panel components. I did not run the app, so pixel sizes below are estimates.

## Summary

- Both problems come from the same cause: the page shows everything at once in three columns that scroll together as one long page.
- Recommended fix: go to two columns. The reasoning chain stays on the left. One sticky "instruments" column on the right holds the pass list, globe and sky dome, sized to fit one screen. Alerts move into a drawer.
- Then cut repeated detail inside each trace step and pass card.

## Problem 2: globe and sky dome are cut off

### Why it happens

- The right rail stacks four panels in this order: globe, pass cards, sky dome, cloud/Doppler chart (`App.tsx:650-681`).
- Together they are roughly 1,500 px tall, which is more than one screen.
- Nothing is sticky. The grid uses `items-start` and the whole page scrolls (`App.tsx:584`).
- The pass cards sit between the two visuals. To see the cards you scroll until the globe is half off the top and the sky dome is half off the bottom. Clicking a card updates both, but neither is fully visible.
- A click selects the pass and pulses the score step in the trace (`App.tsx:668-671`). It does not scroll anything.

### Recommended layout

Two columns at `xl` and above:

```
+--------------------------------------------------------------------------+
| SkyWatch   model   LIVE              UTC  Kp     [Alerts 2] [Run menu v] |
+--------------------------------------------------------------------------+
| Mission: <prompt, one line>                              [New mission]   |
+----------------------------------------+---------------------------------+
| REASONING CHAIN (page scrolls)         | INSTRUMENTS (sticky, one screen)|
|                                        |                                 |
| 01 geocode_location     Pune -> geo_1  | Passes  radio - 9/9 qualified   |
| 02 resolve_and_fetch_tle  ISS -> tle_1 | > P8  22 Dec 01:37  83.5°  88.5 |
| 03 predict_satellite_passes  9 passes  |   P9  22 Dec 11:28  86.6°  88.1 |
| 04 score_viewing_windows  best P8      |   P5  21 Dec 02:25  39.7°  54.4 |
|    (expanded: thought, action, JSON)   |   ... (list scrolls inside)     |
|                                        | +-------------+ +-------------+ |
| FINAL ANSWER                           | |    Globe    | |  Sky dome   | |
|                                        | +-------------+ +-------------+ |
|                                        | Selected: P9 - 22 Dec 11:28 IST |
|                                        | [Cloud / Doppler chart  v]      |
+----------------------------------------+---------------------------------+
```

- **Remove the left rail from the grid.** Move `AlertsPanel` into a drawer opened from a header button. This frees about 270 px.
- **Widen the instruments column** to about 520-560 px. Globe and sky dome then fit side by side at about 250 px each.
- **Make the column sticky**: `position: sticky`, `top` equal to the gap, `max-height: calc(100vh - gap)`, `overflow-y: auto` as a fallback for short screens. The trace scrolls; the instruments stay put.
- **Put the pass list first**, directly above the two visuals it controls. Selector and result are then always on screen together.
- **Give the pass list its own scroll area** (about 6 rows tall). "Show all" then never pushes the visuals down.
- **Collapse the cloud/Doppler chart** by default, or put it in a tab beside the sky dome. It is the least-used of the four panels during pass selection.

Estimated height of the sticky column: title and list about 260 px, visuals about 290 px, selected-pass line and collapsed chart about 80 px. Total about 630 px, which fits a 768 px tall screen.

### Smaller alternative

Keep three columns and only change the right rail:

- Make it sticky with the same `max-height` and `overflow-y: auto`.
- Reorder to pass list, globe, sky dome, chart.
- Turn pass cards into single-line rows and shrink the globe from 300 px to about 220 px.

Tradeoff: much less work, but at 360 px wide the globe and dome still stack. On a laptop screen the sky dome will usually need a small scroll inside the rail. It also does nothing for crowding.

### Narrow screens (below `xl`)

- Stack in this order: prompt, instruments block, trace.
- Keep the pass list and visuals in one block so a tap never needs a scroll to see the result.
- Use tabs (Globe / Sky dome / Chart) when the block is under about 500 px wide.

### Details to watch when implementing

- The globe scan line animates to a fixed `translateY(300px)` (`index.css:346`), matching the globe's `min-h-[300px]` (`GlobePanel.tsx:299`). Change both together.
- `GlobePanel` sets the globe size from its container (`GlobePanel.tsx:132`). Check it resizes correctly when the column width changes.
- `SkyDomeSvg` draws at a fixed `size`. Make it scale with its container (keep the `viewBox`, set width to 100%).

## Problem 1: the UI looks busy

### Layout

- **Alerts drawer.** The alerts rail shows ntfy setup, a Discord status, two test buttons and an alert log all the time. None of it is needed while reading a run. Show a header button with a count of armed rules, and open the full panel on demand. Keep the new-alert banner visible on the main page.
- **Header.** It currently holds nine things: title, model, UTC, Kp, mode chip, replay picker, replay speed, compare toggle, export. Keep title, model, mode chip, UTC and Kp. Move replay picker, replay speed, "Compare bare LLM" and "Export grading bundle" into one "Run" menu.

### Trace steps

Each step card shows Thought, Action, Observation and a raw-JSON toggle, all open, with a status chip, step ID and duration. Four finished steps fill the whole screen.

- **Collapse finished steps to one or two lines**: number, tool name, observation summary, artifact ID. Click to expand Thought, Action and raw JSON.
- **Keep open by default**: the running step, any failed step, and any self-correction step. These are the ones worth reading.
- **Add an "Expand all" toggle** in the trace header.
- **Drop the "OK" chip.** The green check on the timeline already says it. Keep chips for errors and corrections only.
- **Move `step_N` and duration** into the expanded view, or show them dimmed.
- **Remove the box around the Action code.** A step card inside a panel with a boxed code line inside it is three nested borders.

Tradeoff: the last commit made the reasoning chain the centre of the UI, and graders may want to see Thought/Action/Observation without clicking. If so, default "Expand all" to on in replay mode, or keep the Thought line visible (truncated to one line) in the collapsed row.

### Pass list

- **Use rows, not cards.** One line per pass: rank, pass ID, local time, max elevation, duration, score. Cloud cover as a sixth column in optical mode.
- **Drop the count from the title.** "(9)" repeats "9/9 qualified" on the next line.
- **Show the full date and time.** The cards currently truncate it with "…".
- **Mark the best pass with one small badge.** Other ranks can be plain numbers.

### Visual noise

- **Fewer uppercase, letter-spaced labels.** Titles, labels, chips and buttons all use them, so nothing stands out. Keep that style for panel titles only.
- **Use the cyan accent for one meaning**: selected or interactive. Today it also marks artifact IDs, rank chips, the model picker and corner ticks.
- **More space between panels, less inside them.** Raise the grid gap from 16 px to 24 px and let background and spacing separate items instead of borders.
- **Shorten legends.** The globe legend takes three lines. Put it on one line, or behind an info icon.

## Suggested order

1. Sticky instruments column with the pass list on top. This alone fixes the cut-off.
2. Alerts drawer and two-column grid. This gives the instruments column the width for side-by-side visuals.
3. Pass rows instead of cards.
4. Collapsible trace steps.
5. Header "Run" menu and visual clean-up.

## Files that would change

| Change | Files |
| --- | --- |
| Grid, sticky column, drawer, header menu | `frontend/src/App.tsx` |
| Pass rows, inner scroll | `frontend/src/components/PassCards.tsx` |
| Responsive globe and dome sizes | `GlobePanel.tsx`, `SkyDomeSvg.tsx`, `index.css` (scan keyframe) |
| Collapsible chart | `CloudDopplerSvg.tsx` |
| Collapsible steps, fewer chips | `TracePanel.tsx` |
| Drawer wrapper | `AlertsPanel.tsx` |

None of this touches `src/state/runReducer.ts`, so live and replay modes behave the same. Expanded/collapsed state for steps should live in component state, not the reducer.
