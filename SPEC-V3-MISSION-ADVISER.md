# SkyWatch v3: Mission Adviser Specification

**Status:** Draft (future roadmap — not yet implemented)
**Baseline snapshot:** [`SPEC.md`](SPEC.md) (v2, Assignment 3 submission) remains frozen on `main`. Implement this specification on a dedicated branch (e.g. `v3-mission-adviser`) so course grading deliverables and saved replays stay intact.

---

## 1. Problem Statement and Design Thesis

In v2, SkyWatch runs a 6–10 step ReAct loop over 6 granular tools (`geocode_location`, `resolve_and_fetch_tle`, `predict_satellite_passes`, `get_sky_weather_and_space_weather`, `score_viewing_windows`, `create_sky_alert`). Because tool artifact dependencies force a nearly linear order, all physics and scoring are deterministic Python, and prompts/error hints prescribe recovery steps, the LLM mostly acts as a slow router over a fixed pipeline.

### v3 Thesis

Turn SkyWatch into a **mission adviser around a deterministic planning engine**:

- The **deterministic engine** evaluates any fully specified scenario fast, accurately, and reproducibly.
- The **AI agent** earns its API calls only when judgment is needed: interpreting incomplete goals, deciding which uncertainty deserves investigation, negotiating constraint trade-offs, and asking targeted clarifying questions when the evidence creates a genuine choice.
- When a request is already fully specified and feasible, **the agent gets out of the way**.

### Target Call Budget (Design Targets)

| Scenario | Target LLM calls | Execution path |
|---|---|---|
| Form / chip edit | 0 | Deterministic evaluation + UI render |
| Routine natural-language request (feasible, unambiguous) | 1 (+1 optional summary) | Extract `MissionSpec` → deterministic `evaluate_mission` → backend-rendered report |
| Unresolved conflict, ambiguity, or multi-branch trade-off | 1–4 advisory rounds (hard cap: 8) | Bounded advisory loop (`CLARIFY` / `INVOKE` / `FINISH`) |

### Credible Evaluation Baseline

Move the v2 **Bare LLM (no tools)** comparison out of the default live path (it proves only that orbital math needs external data, not that an agent loop is warranted). Measure v3 against:

- **Baseline:** 1 LLM call to extract parameters + the exact same deterministic planning engine and data snapshots.
- **Candidate:** Adaptive Mission Adviser + the same planning engine and snapshots.
- **Metrics:** task completion, constraint violations, unauthorized substitutions, unsupported numerical claims, user effort (turns/clicks), latency, token cost, and whether extra rounds resolved a real uncertainty.

---

## 2. Foundational Engine and Scientific Upgrades

Fix these deterministic abstractions before expanding agent capabilities:

1. **Usable observation intervals (not just culmination checks)**
   - Checking observer darkness at culmination plus `sunlit_fraction > 0` does not guarantee the satellite is sunlit during the dark, unobstructed part of the pass.
   - Compute contiguous overlap intervals:
     $$\text{availability} \;\cap\; \text{above horizon mask} \;\cap\; \text{observer darkness} \;\cap\; \text{satellite sunlight}$$
   - Return interval start/end, usable duration, and peak elevation *within the usable interval*.
   - Keep **geometrically suitable** distinct from **guaranteed naked-eye visibility** (visual magnitude/extinction not modelled). Document the ±2 s shadow bisection tolerance as numerical precision within the model, not a validated ±2 s physical prediction.

2. **Generalize TLEs to Orbital Element Sets (OMM / GP CSV)**
   - CelesTrak now issues 6-digit catalog numbers that legacy 5-digit TLE format cannot represent, and requests GP CSV/JSON downloads no more than once per 2-hour update cycle.
   - Store OMM / GP fields internally and load them via Skyfield's `EarthSatellite.from_omm()`, retaining a TLE adapter only where needed.
   - Store element `epoch_utc` separately from `fetched_at_utc`.
   - Maintain curated aliases for unambiguous common names (e.g. `"ISS"` → NORAD `25544`) so routine lookups do not trigger theatrical ambiguity loops; reserve ambiguity responses for genuinely unclear targets.

3. **Weather and space-weather provenance**
   - Keep Open-Meteo `cloud_cover` explicitly labelled as an hourly area fraction at its forecast timestamp—never present it as minute-level sky-arc certainty. Preserve `null` as `unknown` (never coerce to `0`).
   - Keep NOAA SWPC Kp strictly as **latest observed geomagnetic context**, separated from future-pass forecasts and never folded into an invented RF score penalty.

4. **Honest failure and authorization semantics**
   - `NO_QUALIFYING_PASSES` is a valid evaluation result with per-candidate violation masks, not a tool error.
   - Never silently change the user's goal (`optical → radio`) or delivery channel (`ntfy → in_app`) and count it as "self-correction." Propose substitutions as labelled alternatives and execute only when authorized.
   - Include configured notification capabilities (`in_app`, `ntfy_configured`, `discord_configured`) in the initial capability snapshot so the agent never needs a failed alert call to discover setup state.

5. **Archive input snapshots from day one**
   - Persist exact orbital elements, forecast snapshots, mission revision, and engine version with every evaluation so historical replay and future observation diagnosis stay grounded.

---

## 3. Target Architecture

```mermaid
flowchart TD
  Req["User request or follow-up"] --> Spec["Versioned MissionSpec (rev N)"]
  Spec --> Eval["Deterministic evaluate_mission()"]
  Eval --> Check{"Choice or uncertainty unresolved?"}
  Check -->|"No"| Out["Validated plan or scoped infeasibility\n(backend-rendered facts)"]
  Check -->|"Yes"| Adv["Advisory LLM turn\n(CLARIFY / INVOKE / FINISH)"]
  Adv -->|"INVOKE (≤3 parallel reads)"| Tools["analyze_constraints / evaluate_visibility /\ninspect_candidates / evaluate_mission"]
  Tools --> Check
  Adv -->|"CLARIFY"| User["Targeted user decision"]
  User --> Spec
  Adv -->|"FINISH"| Out
  Out -->|"Explicit user authorization"| Alert["create_sky_alert()\n(revision-checked)"]
```

### Collapse Internal Plumbing

Move dependency scheduling, caching, concurrency, and provider retry policies out of the LLM loop and into a single deterministic evaluator:

| v2 Tool | v3 Responsibility |
|---|---|
| `geocode_location` | Internal service inside `evaluate_mission`. Saved observing sites bypass geocoding; surface clarification only when ambiguity affects the plan. |
| `resolve_and_fetch_tle` | Internal catalog/OMM service with curated aliases and CelesTrak-compliant cooldowns (no blind LLM retry on upstream error). |
| `predict_satellite_passes` | Deterministic engine supporting bounded batches of `(target × site × window)` off the event-loop thread. |
| `get_sky_weather_and_space_weather` | Internal weather alignment service running concurrently with orbital setup; Kp fetched separately only when relevant. |
| `score_viewing_windows` | Deterministic feasibility filter + Pareto/lexicographic ordering + explicit named preference profiles (LLM selects or proposes a profile; never invents ad-hoc weights). |
| `create_sky_alert` | Separate side-effect boundary gated on a valid `mission_revision_id`, explicit event anchor, and user authorization. |

---

## 4. Persistent `MissionSpec` Data Model

Replace stateless single-prompt runs with a versioned, SQLite-persisted `MissionSpec` so follow-ups (*"Actually, I must be home by 8 pm"*) create revision `N+1` and invalidate only affected evaluations instead of restarting from prose.

| Field | Purpose |
|---|---|
| `mission_id`, `revision` | Immutable versioning for branch lineage and alert validation |
| `targets` + `permitted_alternatives` | Target catalog identities and whether alternative targets are allowed |
| `objective` (`optical \| radio`) | Keeps visual and RF goals strictly separate |
| `sites` (saved or resolved), `timezone`, `anchored_window_utc` | Reproducible relative dates and multi-site comparisons |
| `hard_constraints[]` | `{id, field, op, value, unit, origin}` — preserves strictness (`>` vs `>=`) |
| `soft_preferences[]` | Explicit priority order or named preference profile |
| `horizon_profile_ids`, `equipment_profile_id` | Site obstructions and receiver/antenna constraints |
| `authorized_changes`, `authorized_actions` | Explicit scope of what the agent may explore or commit |
| `assumptions[]`, `unresolved_questions[]` | Keeps inferred defaults visible and editable |

Every constraint records its **origin**: `explicit_user`, `accepted_clarification`, or `provisional_default`.

---

## 5. Agent-Facing Tool Surface

### Core Tools (Phase 1 & Phase 2)

1. **`evaluate_mission(mission_revision_id, variants=[], requested_analyses=[]) -> evaluation_id`**
   - Runs geocoding/site lookup, OMM loading, batched propagation, usable-interval calculation, weather alignment, and deterministic feasibility/Pareto analysis.
   - Returns a compact **evidence index** (within ~1.5 KB) instead of a fixed top-5 list:
     `candidate_count`, `feasible_count`, `coverage`, `pareto_candidate_ids`, `near_miss_ids`, `constraint_summary`, `data_quality`, `truncated`.

2. **`analyze_constraints(evaluation_id, mutable_fields, search_bounds, max_changed_fields=2, limit=3) -> constraint_analysis_id`**
   - Computes per-candidate violation masks (handling multi-constraint failures cleanly), near misses, and bounded minimal relaxation sets in Python.
   - Pairs with `evaluate_mission(variants=...)` when a counterfactual needs new orbital/date generation (e.g. extending `hours_ahead` or lowering `min_elevation_deg` below the original generation floor).
   - Counterfactuals are read-only and labelled as **alternatives** until user-authorized.

3. **`inspect_candidates(evaluation_id, filter, sort, requested_fields, limit) -> evidence_id`**
   - Lets the agent inspect candidates beyond the initial index when a preference shifts what matters (e.g. candidate #6 is the only clear evening pass).

4. **`evaluate_visibility(pass_set_id, horizon_profile_id, availability_id) -> visibility_analysis_id`** *(Phase 2)*
   - Applies azimuth/elevation obstruction sectors (`[{az_start_deg, az_end_deg, min_el_deg, provenance}]`) to compute unobstructed illuminated intervals, usable duration, acquisition direction, and time lost to each obstruction.
   - Supports comparing two saved sites (e.g. balcony vs. park) with sensitivity notes for user-estimated obstruction edges. Does **not** infer park access, opening hours, or drive times from place names.

5. **`create_sky_alert(mission_revision_id, branch_id, candidate_id, rule_type, anchor, channel, ...)`**
   - Validates `mission_revision_id` before committing.
   - Countdown alerts specify an explicit `anchor`: `geometric_rise`, `elevation_crossing`, or `usable_optical_start`.
   - Enforces configured channel capability upfront (`in_app | ntfy | discord`).

### Deferred v2+ Tools (Phase 3 — Do Not Build in MVP)

- **Weather robustness & event-driven watch:** `assess_weather_robustness(opportunity_ids, ensemble_ids, threshold_policy_id)` (Open-Meteo Ensemble API threshold agreement and ranking stability; never claim ensemble member count equals exact sighting probability) + `register_plan_watch(plan_id, refresh_policy_id, authorized_change_policy_id)` (deterministic watcher detects material forecast change and invokes the agent *only* when a real choice opens up; never run an LLM on a 5 s poll).
- **Equipment-aware radio planning:** `get_target_operations(target_id, time_window_id, requested_service)` (sourced ARISS/service status with retrieval timestamp and `scheduled | reported_active | unavailable | unknown`) + `assess_equipment(opportunity_ids, equipment_profile_id, operations_id)` (LOS-vector angular tracking rate, tuning range, explicit RF frequency scope).
- **Saved-snapshot observation diagnosis:** `get_run_snapshot(run_id)` + `test_observation_hypothesis(snapshot_id, observation_id, hypothesis_type)` over bounded enums (`time_alignment`, `viewing_direction`, `horizon_overlap`, `illumination_overlap`, `input_revision_sensitivity`), outputting `supported | contradicted | unresolved` (never treating yesterday's forecast as proof of yesterday's actual clouds).
- **Session scheduling:** `search_targets(capability_filters, catalog_snapshot_id, limit)` + `schedule_session(opportunity_ids, availability_id, resource_constraints, setup_times, preference_policy_id)` over a small curated catalog with server-verified non-overlap and setup gaps.

---

## 6. Agent Loop, Protocol, and Guardrails

### Decision Vocabulary

Every advisory LLM turn returns a schema-validated JSON object (discriminated union) with one of three actions:

- `CLARIFY`: `{action: "CLARIFY", question, choices[], affected_constraint_ids[], public_decision_brief}`
- `INVOKE`: `{action: "INVOKE", calls[1..3], public_decision_brief}` — independent read calls referencing **only existing artifacts** (never chaining uncreated artifacts in one batch).
- `FINISH`: `{action: "FINISH", status, selected_candidate_ids[], comparison_ids[], evidence_refs[], explanation}`

### Guardrails

1. **Schema + semantic validation:** `response_mime_type="application/json"` is not a contract. Enforce a JSON schema plus server-side checks on artifact ownership, units, allowed mutable fields, and search bounds. If adopting native Gemini tool calling later, disable SDK automatic function calling so all tool calls stay inside our budget and trace, and preserve full SDK content parts/thought signatures during an active tool episode.
2. **Factual tool observations only:** Tools report violations, near misses, candidate attributes, and configured capabilities. Remove scripted instructions like *"Switch to radio"* or *"Fall back to in-app."* Return cached artifacts directly for identical canonical reads instead of throwing `DUPLICATE_CALL`.
3. **Backend-rendered facts:** Branch-scoped references (`B2/P5`) map to immutable artifact records. The backend renders timestamps, elevations, durations, cloud percentages, and Doppler extrema; the LLM writes the trade-off rationale without retyping numbers.
4. **Honest stopping and multi-dimensional budgets:**
   - Default 4 advisory rounds (hard cap 8), ≤3 parallel reads per turn, ≤6 additional scenario variants, explicit `target × site × window` compute limits, and separate token/request/wall-time caps.
   - Stop early when a supported plan satisfies the mission with no decision-changing uncertainty, or after repeated no-progress rounds.
   - On budget exhaustion, return `PARTIAL` or `BUDGET_EXHAUSTED` with verified findings and remaining questions rather than forcing a synthetic final answer on the last iteration.
5. **Single-process execution discipline:**
   - Run bounded orbital batches off the event loop (check cancellation between chunks and discard late results from superseded mission revisions); generate dense ground tracks and charts lazily on candidate selection.
   - Keep all Gemini, weather, CelesTrak, and webhook calls outside SQLite transactions; commit artifacts before publishing SSE events that reference them.

---

## 7. UI and Observability Evolution

1. **Mission bar above the trace:** Show editable hard-constraint chips, preference order, authorized alternatives, and unresolved questions so the user sees *what SkyWatch thinks the mission is* at a glance.
2. **Branch comparison graph (evolving `@xyflow/react`):** Collapse `geocode → OMM → passes → weather` inside each evaluation node. Make the graph show the original mission, evaluated alternatives (sites, dates, relaxations), branch status (`feasible | rejected | uncertain | selected | superseded`), and the evidence or user decision linking branches. Use branch-scoped IDs (`B2/P5`).
3. **Public decision records:** Display concise records (`Question → Evidence requested → Result → Effect on plan`) as the primary audit view. Move Gemini's native thinking summary into an optional developer drawer.
4. **Synchronized instruments per selected branch:**
   - **Pass table:** usable duration, usable peak elevation, violation badges, weather status, preference rank.
   - **Sky dome:** overlay directional horizon masks; distinguish illuminated, eclipsed, obstructed, and usable arc segments.
   - **Globe:** display compared sites and tracks with active branch highlight.
   - **Weather / Doppler charts:** show forecast timestamps/thresholds and assumed service/equipment limits.
   - **Alerts drawer:** show committed mission revision, event anchor, channel, and allowed replanning scope.

---

## 8. Phased Roadmap

| Phase | Scope | Exit Criteria |
|---|---|---|
| **Phase 0 — Preserve v2** | Tag/keep Assignment 3 `main` intact; cut `v3-mission-adviser` branch; add snapshot archiving schema | v2 demos and replay site remain unaffected |
| **Phase 1 — Weekend MVP** | Engine fixes (usable overlap intervals, OMM/GP loader, violation masks, curated aliases); versioned `MissionSpec`; coarse `evaluate_mission`; `analyze_constraints` (2 relaxations: lower elevation vs. +1 day); `inspect_candidates`; `CLARIFY / INVOKE / FINISH` loop with 1 follow-up turn; side-by-side original vs. alternative UI | Routine query finishes in ≤1 LLM call; Demo 1 negotiates constraint conflict without altering optical objective or channel |
| **Phase 2 — Sightline & Site Comparison** | Saved site profiles + azimuth/elevation horizon masks; `evaluate_visibility`; 2-site comparison; Sky Dome mask & usable-segment overlay | Demo 2 compares balcony vs. park and quantifies usable viewing gained |
| **Phase 3 — Ambitious v2** | Weather ensemble robustness + event-triggered plan watch; ARISS/equipment-aware RF planning; saved-snapshot observation diagnosis; curated-catalog session scheduling | Demo 3 diagnoses a missed pass from archived snapshots with calibrated `supported / contradicted / unresolved` verdicts |

---

## 9. Verification Scenarios (Killer Demos)

Keep recorded fixture replays for each scenario alongside a **control case** where the initial mission is feasible and the agent stops after a single extraction + deterministic evaluation (0 advisory rounds):

1. **Demo 1 — Constraint conflict negotiation (Phase 1):**
   > *"Find a naked-eye ISS pass from Pune before 9 pm, above 65°, below 5% clouds, within the next three days. If none qualifies, keep the naked-eye and cloud requirements. Compare accepting a lower elevation against waiting one additional day, and ask me only if my preference changes the recommendation."*
   - **Verifies:** scoped infeasibility, candidate-level violation masks, bounded counterfactual comparison, zero unauthorized goal/channel changes, and targeted clarification only when needed.

2. **Demo 2 — Sightline-aware site decision (Phase 2):**
   > *"Compare my saved balcony and park sites. My balcony's eastern sky is blocked below about 35°, and I would rather stay home unless the park adds at least two minutes of usable viewing. Show which illuminated part of the pass I can see from each site."*
   - **Verifies:** horizon mask parsing/clarification, usable-interval math (`darkness ∩ sunlit ∩ unobstructed`), synchronized sky-dome overlays, and numerical comparison driving a real user choice.

3. **Demo 3 — Evidence-directed observation diagnosis (Phase 3):**
   > *"I missed the pass you recommended yesterday. I started at 8:12 pm, watched west, and saw a light disappear near overhead. Use the saved prediction to check whether I was late, looking in the wrong direction, or seeing an eclipse transition. Tell me what the evidence cannot establish."*
   - **Verifies:** archived snapshot lookup, hypothesis elimination across bounded checks, and calibrated conclusions that explicitly separate proven facts from unverified actual sky conditions.
