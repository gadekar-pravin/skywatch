# SkyWatch Mission Control: Specification

Status: v2, audited and implemented in the `skywatch` repository.
Approved UI reference: `skywatch-mockup.html` (interactive mockup, illustrative data).

## 1. Overview and rubric mapping

**SkyWatch Mission Control** is an agentic web app that plans satellite observations. It covers optical viewing (naked-eye passes) and radio reception (RF Doppler). It combines:

- live orbital elements (CelesTrak),
- deterministic SGP4 propagation (Skyfield),
- twilight and Earth-shadow geometry,
- hourly cloud forecasts (Open-Meteo),
- current space weather (NOAA Kp),
- persistent alert rules with an in-app watcher and optional phone push.

### Why a bare LLM fails

| Need | Bare LLM behaviour |
|---|---|
| Pass times, azimuth, elevation | Invents plausible numbers. SGP4 is not something it can compute. |
| Eclipse transitions mid-pass | No geometry. Cannot say when the ISS enters Earth's shadow. |
| Cloud cover at pass time | No live data. |
| RF Doppler at 145.800 MHz | Cannot compute range rate. |
| "Tell me when X happens" | Cannot run in the background. |

### Rubric mapping

| Assignment requirement | SkyWatch feature |
|---|---|
| Handle something an LLM cannot do alone | Orbit propagation, shadow geometry, live weather, Doppler, background monitoring (§4, §5) |
| Call the LLM in a loop with full history | Explicit ReAct JSON loop, full history each turn (§3) |
| Show reasoning chain, each tool call and result | Streaming trace panel with thought, args, result, latency, self-correction badges (§7) |
| At least 3 custom tools, each different from other students | 6 domain tools (§4) |
| Clear name, described schema, helpful error | Pydantic models plus a standard error envelope with recovery hints (§4) |
| Keep things simple | Single backend process, SQLite, no auth, local-first (§6) |
| YouTube demo | 4 presets and a runbook (§8) |
| GitHub repo, LLM logs, README tool table | One-click grading bundle export (§8) |

## 2. Architecture and repository layout

```mermaid
flowchart LR
  subgraph Browser["Browser: React + Vite + Tailwind"]
    UI_Globe["Globe panel (globe.gl)"]
    UI_Sky["Sky dome (SVG)"]
    UI_Chart["Cloud and Doppler (SVG)"]
    UI_Trace["Trace timeline"]
  end
  subgraph API["FastAPI: REST and SSE"]
    Loop["ReAct agent loop (google-genai, gemini-3.8-flash)"]
    Bare["Bare LLM runner (no tools)"]
    Reg["Tool registry (6 Pydantic tools)"]
    Watch["Background asyncio watcher"]
  end
  subgraph Core["Core services"]
    Orb["Orbital engine: Skyfield builtin timescale + Meeus Sun"]
    DB[("SQLite: runs, run_events, artifacts, api_cache, alert_rules, alert_deliveries, app_settings")]
  end
  subgraph Ext["External zero-key APIs"]
    OMG["Open-Meteo Geocoding"]
    OMF["Open-Meteo Forecast"]
    CT["CelesTrak GP"]
    SWPC["NOAA SWPC Kp"]
  end
  Push["Optional push: ntfy.sh topic or Discord webhook"]
  Browser <-->|"REST and SSE"| API
  Loop --> Reg
  Loop --> DB
  Reg --> Orb
  Reg --> DB
  Reg --> OMG
  Reg --> OMF
  Reg --> CT
  Reg --> SWPC
  Watch --> DB
  Watch --> Orb
  Watch --> SWPC
  Watch --> Push
```

### Directory layout

```text
skywatch/
├── backend/
│   ├── pyproject.toml            # managed with uv
│   ├── uv.lock
│   ├── app/
│   │   ├── main.py               # FastAPI app, routes, SSE
│   │   ├── config.py             # env settings
│   │   ├── db.py                 # SQLite (WAL), migrations
│   │   ├── agent/{loop,prompts,parser}.py
│   │   ├── tools/{registry,geocode,celestrak,passes,weather,scoring,alerts}.py
│   │   ├── orbital/{engine,solar}.py
│   │   ├── monitor/watcher.py
│   │   └── export/bundle.py
│   ├── data/fallback_tles.json
│   └── tests/
├── frontend/
│   ├── package.json, vite.config.ts
│   ├── public/textures/earth-night.jpg
│   └── src/{App.tsx, state/runReducer.ts, components/*}
├── logs/                         # exported runs committed for grading
├── .env.example, .gitignore, README.md, SPEC.md
```

Frontend components: `GlobePanel`, `SkyDomeSvg`, `CloudDopplerSvg`, `PassCards`, `TracePanel`, `LlmIoPanel`, `BareLlmDiff`, `AlertsPanel`, `ExportDialog`.

## 3. ReAct agent loop and LLM contract

### Upgrades over the reference loop

Reference: course starter script `10_full_agent.py`.

| Reference behaviour | SkyWatch |
|---|---|
| Sync `generate_content`, blocks the event loop | `client.aio`, async end to end |
| Fixed 10 s sleep before every call | No fixed sleep. Exponential backoff only on HTTP 429 |
| `max_iterations=5` | 12, with the last iteration reserved for the final answer |
| No reasoning field | Required `thought` on every turn |
| `tools[name](**args)` unguarded | Pydantic validation, exceptions become tool errors the model can read |
| Greedy `re.search(r'\{.*\}')` | `json.JSONDecoder().raw_decode()` from the first `{` |
| `answer` wins if both keys present | Mixed envelopes are rejected |
| One concatenated prompt string | `system_instruction` plus `types.Content` turns. Full history still sent every turn |
| Model name defaults to a preview ID | `GEMINI_MODEL` from `.env` |

### LLM configuration

- SDK: `google-genai`, async (`client.aio.models.generate_content`).
- Model: `GEMINI_MODEL=gemini-3.8-flash` by default from `.env` (selectable per run in the UI alongside `gemini-helium`).
  - **Verified:** Both `gemini-3.8-flash` and `gemini-helium` were benchmarked live against the 4 presets (`backend/scripts/compare_models.py`). `gemini-3.8-flash` completed 4/4 presets with 0 format errors (~107 s total) vs. `gemini-helium` (~358 s total, 2 format errors).
- Config: `response_mime_type="application/json"`, `temperature=0.1`, **no `response_schema`**.
  - Reason (advisor guidance, unverified against this model): an open `tool_arguments` object fits provider schemas poorly, and schema mode may reorder keys so `answer` precedes `thought`. If the smoke test shows schema mode works and keeps key order, it may be adopted.
- `system_instruction` includes the tool catalogue, the two envelopes, rules, and the current UTC time (ISO 8601).

### Turn envelopes (exactly one per turn)

Tool call:

```json
{"thought": "Short reason for the next action.", "tool_name": "geocode_location", "tool_arguments": {"query": "Pune"}}
```

Final answer:

```json
{"thought": "Short synthesis.", "answer": "Final text for the user.", "evidence_refs": ["step_3", "step_5"]}
```

### Loop guardrails

1. Strip optional code fences, then `raw_decode` from the first `{` and require complete consumption (reject trailing non-whitespace garbage or a second JSON object).
2. Every LLM call counts toward `max_iterations=12`. `response.text is None` (safety or length stop) and malformed envelopes share a budget of **2 consecutive format retries**, each emitting a `format_error` event; exceeding 2 consecutive format retries terminates the run with `run_failed`.
3. Reject envelopes with both `tool_name` and `answer` or missing required keys. Ignore and log unknown extra top-level keys rather than failing a valid turn.
4. Transient LLM errors (HTTP 429, 5xx, network timeout): cap at 3 retries with exponential backoff and a 30 s per-call timeout.
5. Unknown tool or invalid arguments return the error envelope (§4) as a `role="user"` `types.Content` observation prefixed `[step_N]`. This does not consume a format retry.
6. Duplicate-call guard: deduplicate only against prior **successful** identical `(tool_name, canonical_args)` calls, returning `DUPLICATE_CALL` pointing to `step_N` and the existing artifact ID. Allow 1 identical retry after `UPSTREAM_UNAVAILABLE`.
7. At iteration 12 (`max_iterations`), append "Final step: produce the answer JSON from gathered evidence". If iteration 12 still fails to return a valid final envelope, terminate with `run_failed`.
8. Freeze the run-start UTC timestamp in `system_instruction`. Step IDs are server-generated; artifact IDs are short and per-run: `geo_1`, `tle_1`, `pass_1`, `wx_1`, `score_1`, `alert_1`.
9. Server sets `self_corrected: true` on the first successful `tool_result` for a tool after an earlier `tool_error` on that same tool in the same run (so live UI, replay, and README counts match).
10. `evidence_refs` are checked against completed steps; unknown refs are dropped and flagged in event metadata without discarding a valid answer.
11. Observations sent to the LLM are capped at about 1.5 KB (top N passes plus summary). Full geometry and hourly arrays go to the UI as `artifact_update` events and to SQLite only.

### Bare LLM comparison

If `compare_bare_llm` is true, start a parallel call with the same user prompt and frozen run-start UTC timestamp, zero tools, and plain-text output. Await or time out (`30 s`) this task **before** emitting the terminal `run_completed` / `run_failed` event (on timeout or error, emit `bare_llm_result` with `status: "error"`). The UI displays the raw bare-LLM answer beside SkyWatch's structured pass/alert results and provenance (no fragile regex-parsed numeric delta table). The bare response is saved in the run log.

## 4. Tools, schemas and self-recovery

### Error envelope

All tool failures return this as the observation:

```json
{
  "status": "error",
  "error": {
    "code": "AMBIGUOUS_TARGET",
    "message": "Human-readable cause.",
    "hint": "What to change.",
    "recovery_action": {"tool": "resolve_and_fetch_tle", "details": "Re-call with norad_id."}
  }
}
```

Error codes: `AMBIGUOUS_TARGET`, `VALIDATION_ERROR`, `NO_MATCH`, `NO_QUALIFYING_PASSES`, `ARTIFACT_NOT_FOUND`, `DUPLICATE_CALL`, `UPSTREAM_UNAVAILABLE`.

Non-fatal issues (such as fallback TLE age > 7 days or NOAA Kp outage while Open-Meteo succeeded) return `status: "ok"` with an optional `warnings: [{code, message}]` list (`STALE_DATA`, `KP_UNAVAILABLE`). Every tool success response includes `status: "ok"` and its produced artifact ID.

Rules for all tools:

- Argument models use `ConfigDict(extra="forbid")` with lax coercion (Gemini may send `"72"` for a number) and `Field(ge=, le=)` bounds.
- Validation errors list valid field names, units, and the artifact IDs that exist in the current run.
- A tool never relaxes a user constraint silently. It may suggest a relaxation. The final answer must state any change.

### Tool summary

| # | Tool | Needs | Produces |
|---|---|---|---|
| 1 | `geocode_location` | place text | `geo_N` |
| 2 | `resolve_and_fetch_tle` | satellite name or NORAD ID | `tle_N` |
| 3 | `predict_satellite_passes` | `geo_N`, `tle_N` | `pass_N` |
| 4 | `get_sky_weather_and_space_weather` | `pass_N` | `wx_N` |
| 5 | `score_viewing_windows` | `pass_N`, optionally `wx_N` | `score_N` |
| 6 | `create_sky_alert` | pass or location data, channel | `alert_N` |

### 4.1 `geocode_location(query: str, country_code: str | None = None, candidate_id: int | None = None)`

- Source: `https://geocoding-api.open-meteo.com/v1/search?name=<q>&count=10` (no key). Cache 7 days.
- Verified fields per result: `id`, `name`, `latitude`, `longitude`, `elevation`, `country_code`, `timezone`, `population`, `admin1`.
- Selection:
  1. If `candidate_id` is supplied, select that exact Open-Meteo `id` from the cached/fetched candidates (enables resolving same-country ambiguities like two Springfields in the US).
  2. Filter by `country_code` **before** ranking when `country_code` is provided.
  3. If 1 candidate remains, or the top candidate's population is at least 5× the next candidate's (missing population counts as 0, floor 1), select it and return others under `alternatives`.
  4. Otherwise return `AMBIGUOUS_TARGET` with up to 5 candidates (`{candidate_id, name, admin1, country_code, population}`).
- Result: `{status: "ok", location_id: "geo_1", name, admin1, country_code, latitude, longitude, elevation_m, timezone, alternatives}`.

### 4.2 `resolve_and_fetch_tle(satellite_query: str | None = None, norad_id: int | None = None)`

- Validator: exactly one of the two arguments.
- Name search: `https://celestrak.org/NORAD/elements/gp.php?NAME=<q>&FORMAT=JSON`.
  - Verified fields: `OBJECT_NAME`, `OBJECT_ID`, `NORAD_CAT_ID`, `EPOCH`, orbital elements. There is **no object-type field**.
  - Verified miss behaviour: CelesTrak returns **HTTP 404** with plain-text body `No GP data found` for unknown `NAME` or `CATNR` — map HTTP 404 or non-JSON `"No GP data found"` cleanly to `NO_MATCH`.
  - Verified example: `NAME=ISS` returned 18 objects, including `UME (ISS)` 8709, `UME-2 (ISS-B)` 10674, `ISS (ZARYA)` 25544, `ISS (UNITY)` 25575, and unrelated names such as `SWISSCUBE`.
  - Ranking & resolution: de-prioritise names containing ` DEB` or ` R/B`. If there is **exactly one** case-insensitive exact `OBJECT_NAME` match (e.g., `"ISS (ZARYA)"` or `"NOAA 19"`), resolve directly to its `NORAD_CAT_ID` and fetch the TLE via `CATNR`. Otherwise return `AMBIGUOUS_TARGET` with up to 8 ranked `{name, norad_id, object_id}` candidates.
- Direct fetch by ID: `https://celestrak.org/NORAD/elements/gp.php?CATNR=<id>&FORMAT=TLE` (3 lines, verified).
- Caching: SQLite, TTL at least 7200 s, applied to both name searches and TLEs. Per-key `asyncio.Lock`, negative cache, custom `User-Agent`.
- Fallback: `backend/data/fallback_tles.json` with curated satellites. Results carry `source: "fallback"` and `age_hours`; age over 7 days appends a `STALE_DATA` entry to `warnings`.
- Result: `{status: "ok", tle_artifact_id: "tle_1", name, norad_id, epoch_utc, age_hours, source, warnings}`. Lines 1 and 2 are stored in the artifact, not sent to the model.

### 4.3 `predict_satellite_passes(location_id, tle_artifact_id, hours_ahead=72, min_elevation_deg=15.0, downlink_mhz=None)`

- Bounds: `hours_ahead` 1 to 168, `min_elevation_deg` 5 to 80, `downlink_mhz` 10 to 30000.
- Unknown artifact IDs return `ARTIFACT_NOT_FOUND` with the valid IDs in the current run.
- Zero passes found (e.g., ISS from high-latitude Tromsø or overly high `min_elevation_deg`): return `NO_QUALIFYING_PASSES` with a hint to lower `min_elevation_deg` or increase `hours_ahead`. Handle always-above-horizon (GEO) orbits cleanly when `find_events` emits no crossings.
- Engine: §5. AOS and LOS are crossings of `min_elevation_deg`, not the geometric horizon (stated in result). Clipped passes (in progress at `t0` or truncated at `t1`) are marked `clipped_start` / `clipped_end`.
- Per pass (stored in `pass_N`): stable ID (`P1`...), `aos_utc`, `culmination_utc` (max elevation), `closest_approach_utc` (min range), `los_utc`, observer local display strings, duration, max elevation, azimuths at AOS/culmination/LOS, observer sun altitude at culmination, `sunlit_fraction`, `sunlit_seconds`, `shadow_transitions: [{time_utc, state}]` (bisection-refined to ±2 s), `clipped_start`, `clipped_end`, sky-dome samples, ground-track points, and if `downlink_mhz` is set, Doppler shift at AOS/culmination/closest-approach/LOS plus sampled curve.
- Result to the LLM: `{status: "ok", pass_artifact_id, passes_found, window_utc, top: [up to 5 summaries], note}`.

### 4.4 `get_sky_weather_and_space_weather(pass_artifact_id, include_space_weather=True)`

- `pass_artifact_id` is required; coordinates, observation window, and exact pass UTC times come from the artifact so the model never copies timestamps.
- Cloud and visibility: `https://api.open-meteo.com/v1/forecast?latitude=..&longitude=..&hourly=cloud_cover,visibility&timezone=UTC&forecast_days=N` where `N = min(16, ceil(hours_ahead / 24) + 1)`.
  - Verified: with `timezone=UTC`, times are naive strings like `2026-12-19T00:00`. Attach `timezone.utc` explicitly. Pass-time values use the UTC hour containing culmination. Null hourly values remain `null` (never coerced to `0`).
  - Verified units: cloud cover in %, visibility in metres.
- Kp: `https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json`.
  - Verified current format: array of objects `{time_tag, Kp, a_running, station_count}`. Parser also accepts the older header-row-plus-lists format. Labelled as latest observed value, not a forecast.
- Partial failure policy:
  - Open-Meteo succeeds, NOAA Kp fails → return `status: "ok"`, `kp: null`, and warning `KP_UNAVAILABLE`.
  - Open-Meteo fails → return `UPSTREAM_UNAVAILABLE` (radio scoring can still proceed directly from `pass_N` without weather).
- Result: `{status: "ok", weather_artifact_id, pass_artifact_id, per_pass: [{pass, cloud_cover_pct, visibility_km}], kp: {latest, time_tag, label} | null, warnings, note}`. Hourly arrays go to the UI only.

### 4.5 `score_viewing_windows(pass_artifact_id, weather_artifact_id=None, observation_mode="optical", max_cloud_pct=35.0, prefer_evening=False)`

- `optical`: requires `weather_artifact_id` belonging to the same `pass_artifact_id` (otherwise `VALIDATION_ERROR`). A pass qualifies when all hold: observer sun altitude at culmination ≤ −6°, `sunlit_fraction > 0`, `cloud_cover_pct` is not `null` and ≤ `max_cloud_pct`. Clipped passes are flagged in output. Score weights are constants in `scoring.py`, documented in `README.md`.
- `radio`: weather optional. Daylight and cloud are ignored. Score uses max elevation and duration.
- Zero qualifying passes: `NO_QUALIFYING_PASSES` with rejection counts (`daylight`, `eclipsed`, `cloud_above_limit`, `cloud_unknown`), nearest candidates, and suggested relaxations.
- Result: `{status: "ok", score_artifact_id, mode, constraints, analysed, qualifying, rejected, ranked: [{pass, score, clipped, reason}], caveat}`.
- Caveat always included for optical mode: potential optical visibility only; brightness/magnitude is not modelled.

### 4.6 `create_sky_alert(rule_type, channel="in_app", pass_artifact_id=None, pass_id=None, lead_minutes=None, location_id=None, tle_artifact_id=None, min_elevation_deg=None, kp_threshold=None)`

| `rule_type` | Required | Units |
|---|---|---|
| `pass_countdown` | `pass_artifact_id`, `pass_id`, `lead_minutes` | minutes, 1 to 120 |
| `live_proximity` | `location_id`, `tle_artifact_id`, `min_elevation_deg` | degrees, 5 to 80 |
| `kp_threshold` | `kp_threshold` | Kp, 1.0 to 9.0 |

- Model validator names missing fields and units for the chosen `rule_type`. For `pass_countdown`, reject rules whose fire time (`AOS − lead_minutes`) is already in the past (`VALIDATION_ERROR`).
- The model chooses only the `channel` enum (`in_app | ntfy | discord`). It never supplies a URL, topic, or webhook.
- Requesting `ntfy` or `discord` before the user has configured that destination (UI Settings for `ntfy`; `.env` for `discord`) returns `VALIDATION_ERROR` explaining how to configure it or fall back to `in_app`.
- Copies needed snapshot data (pass times, coordinates, TLE lines) into `alert_rules` so rules outlive the run. `live_proximity` rules expire automatically after 7 days (stale frozen TLE).
- Result: `{status: "ok", alert_id, rule_type, channel, fires_at_utc, fires_at_local, dedupe_key}` (`fires_at_utc` and `fires_at_local` are `null` for recurring `live_proximity` and `kp_threshold` rules).

## 5. Orbital and astronomy engine

- Library: `skyfield` with `load.timescale(builtin=True)`. No ephemeris file is needed for satellite geometry.
- Verified locally (Python 3.13, `uv run --with skyfield --with sgp4`): `sgp4.api.accelerated` is `True`, the builtin timescale loaded with no download, `find_events` returned 8 culminations for Pune over 72 h, and `sat.at(t).frame_xyz(true_equator_and_equinox_of_date).km` ran offline cleanly.
- Passes: `sat.find_events(observer, t0, t1, altitude_degrees=min_elevation_deg)`. Handle passes already in progress at `t0` (`clipped_start=True`) and passes cut off at `t1` (`clipped_end=True`).
- Topocentric geometry: `(sat - observer).at(t).altaz()`. Distinguish **culmination** (max elevation from `find_events`, where `|range_rate| < 0.1 km/s`) from **closest approach** (minimum range, where Doppler crosses 0 Hz).
- Range rate: `frame_latlon_and_rates` for radial velocity (includes Earth rotation). Verified sample value: −2.66 km/s at 15° elevation.
- Doppler (first order): `Δf_hz = −f0_hz × range_rate_km_s / 299792.458`. Approaching satellite (negative range rate) gives a positive shift.
- Sun: `app/orbital/solar.py`, a low-precision Meeus solar position (about 0.01°, true equator and equinox of date, UTC). Used for observer sun altitude and Earth-shadow test.
- Shadow test: obtain `r_sat` in the exact same frame via `sat.at(t).frame_xyz(true_equator_and_equinox_of_date).km`. Sample 30 points per pass; whenever illuminated state flips between adjacent samples, refine the crossing by bisection to ±2 s. A point is in shadow when `dot(r_sat, u_sun) < 0` and perpendicular distance from the Earth–Sun axis is `< 6378.137 km`.
- Time: UTC internally. Convert to observer local time only for display strings.
- Disclaimers shown in UI and tool output: potential optical visibility only, Doppler is first order, Kp is current only.

## 6. Backend API, persistence and watcher

### Endpoints

| Method and path | Purpose |
|---|---|
| `POST /api/runs` | Body `{prompt, compare_bare_llm, preset_id?}`. Single active run at a time (`409 Conflict` if busy). Returns `{run_id}` |
| `GET /api/runs/{id}/stream` | SSE (`id: <seq>`). Subscribes first, replays `seq > Last-Event-ID`, drops duplicates ≤ last replayed `seq` |
| `GET /api/runs` | List saved runs for the replay picker |
| `GET /api/runs/{id}/replay` | Ordered persisted events for deterministic replay |
| `GET /api/runs/{id}/export?format=jsonl\|md\|readme` | Redacted grading logs and README tool matrix (also auto-written to `logs/` on run completion) |
| `GET /api/alerts`, `DELETE /api/alerts/{id}` | List active rules plus recent deliveries; delete a rule |
| `POST /api/alerts/simulate` | Fires a clearly labelled simulated in-app alert (`sim:<alert_id>:<uuid>`); never pushes externally |
| `POST /api/alerts/test-push` | Sends one explicit user-triggered test message to the configured destination |
| `GET/PUT /api/settings/notifications` | Read/update validated `ntfy` topic slug; reports `discord_configured: bool` from `.env` (never returns webhook URL) |
| `GET /api/monitor/stream` | SSE: 1 Hz live satellite position (most recently queried satellite, defaulting to ISS #25544 from cache/fallback; includes `tle_epoch_utc`, the epoch of the TLE it was propagated from, or null), `alert_triggered`, `kp_update` |
| `GET /api/health` | Liveness |

### SSE event contract

Every event is persisted to `run_events` with `UNIQUE(run_id, seq)` under a per-run `asyncio.Lock` **before** publishing, sent with SSE `id: <seq>`, and carries `{run_id, seq, ts, type, step_id?, payload}`. Exactly one terminal event (`run_completed` or `run_failed`) is always emitted last (after any bare-LLM task settles).

| Event type | Key `payload` fields |
|---|---|
| `run_started` | `prompt, model, utc_now, compare_bare_llm` |
| `iteration_started` | `iteration, max_iterations` |
| `thought` | `step_id, iteration, thought, thought_summary?` (Gemini's native thought summary for that turn, when the model returned one) |
| `format_error` | `iteration, reason, retry_count` |
| `tool_call` | `step_id, iteration, tool_name, args` |
| `tool_result` | `step_id, tool_name, status, summary, observation, artifact_ids, latency_ms, self_corrected` |
| `tool_error` | `step_id, tool_name, code, summary, observation, latency_ms` |
| `artifact_update` | `artifact_id, kind, payload` |
| `bare_llm_result` | `status, text, latency_ms, error?` |
| `llm_request` | `call_id` (`llm_N` per agent call, `llm_bare` for the bare-LLM call), `call` (`agent` or `bare`), `iteration?, model, system_instruction?` (first agent call and the bare call only), `new_messages` (`[{role, text}]` added since the previous agent call), `message_count` (total messages sent). Emitted just before each Gemini call |
| `llm_response` | `call_id, call, iteration?, status` (`ok` or `error`), `text` (raw reply), `thought_summary?, latency_ms, usage?` (`prompt_tokens, output_tokens, thought_tokens, total_tokens`, as Gemini reports them), `error?`. Emitted when the call returns, before any event it produces |
| `final_answer` | `step_id, answer, evidence_refs, dropped_refs` |
| `run_completed` | `total_steps, total_ms, self_corrections` |
| `run_failed` | `code, message` |

### SQLite (`backend/data/skywatch.db`, WAL)

Access via `aiosqlite` with `PRAGMA journal_mode=WAL` and `PRAGMA busy_timeout=5000`. Keep all outbound HTTP calls outside DB transactions. On startup, mark any stale `running` runs as `failed`. Exclude `backend/data/skywatch.db*` in `.gitignore` while tracking `backend/data/fallback_tles.json`.

| Table | Key columns |
|---|---|
| `runs` | `run_id`, `prompt`, `model`, `status`, `started_at`, `ended_at` |
| `run_events` | `id`, `run_id`, `seq` (`UNIQUE(run_id, seq)`), `event_type`, `payload_json`, `created_at` |
| `artifacts` | `run_id`, `artifact_id`, `kind`, `payload_json` |
| `api_cache` | `cache_key`, `payload_json`, `fetched_at`, `ttl_seconds`, `is_negative` |
| `alert_rules` | `alert_id`, `rule_type`, `channel`, `config_json`, `expires_at`, `created_at`, `active` |
| `alert_deliveries` | `dedupe_key` UNIQUE, `alert_id`, `delivered_at`, `channel`, `status` (`pending\|sent\|failed`), `simulated` |
| `app_settings` | `key`, `value` |

### Watcher & deduplication

- Single uvicorn worker bound to `127.0.0.1:8000`, no `--reload` while recording; keep strong references to background tasks.
- Evaluates rules using cached/copied TLEs (zero CelesTrak polling) every 5 s, and checks NOAA Kp every 15 minutes.
- Reserves `dedupe_key` with `status='pending'` via atomic unique insert before pushing, then updates to `sent` or `failed` (at-most-once attempt semantics for v1; restarts never double-send):

| Rule type | `dedupe_key` | Behaviour |
|---|---|---|
| `pass_countdown` | `<alert_id>:<channel>:countdown:<aos_utc>` | One-shot (`active=0` after fire). After downtime: fires late if still before AOS, else expires. |
| `live_proximity` | `<alert_id>:<channel>:prox:<rise_utc_min>` | Precomputed rise UTC (to the minute) from `find_events` on the rule's frozen TLE (no live elevation jitter). Expires after 7 days. |
| `kp_threshold` | `<alert_id>:<channel>:kp:<time_tag>` | Fires once per qualifying 3-hour SWPC observation `time_tag`. |
| Simulated alert | `sim:<alert_id>:<uuid>` | Never collides with real delivery keys; never pushes externally. |

### Security

- Bind to `127.0.0.1` only. Use Vite's `/api` dev proxy with **no permissive CORS middleware** (blocks cross-origin localhost POSTs).
- `ntfy`: topic must match `^[A-Za-z0-9_-]{3,64}$`; URL built server-side as `https://ntfy.sh/<topic>`.
- `Discord`: strictly `.env`-only (`DISCORD_WEBHOOK_URL`, validated against `^https://discord\.com/api/webhooks/[0-9]+/[A-Za-z0-9_.-]+$`; never editable or readable via UI).
- Outbound push: `httpx`, `follow_redirects=False`, 5 s timeout.
- Central redactor strips API keys, `ntfy` topics, and Discord webhook tokens from logs, SSE payloads, exports, and prompts.

## 7. Frontend specification

Production version of the approved mockup. Stack: React, Vite, TypeScript, Tailwind, `globe.gl`.

- Layout: three columns at `lg` and up (`290px | minmax(0,1fr) | 380px`), stacked below.
- State: one `runReducer` consumes events from live SSE and replay so both paths render identically. Replay has speed control, a visible `REPLAY` badge, and ignores `/api/monitor/stream` live overlays while replaying a historical run.
- `EventSource` is closed explicitly on `run_completed` and `run_failed`.
- **GlobePanel**
  - `globe.gl` created once in `useEffect`, disposed on unmount (`renderer().dispose()`, `forceContextLoss()`), safe under StrictMode.
  - `ResizeObserver` sets width and height so the globe stays in the centre column.
  - Earth texture bundled in `public/textures/`. No CDN.
  - Only the satellite point updates at 1 Hz. Paths and rings update on artifact or pass selection.
  - Live position and selected future pass use different styles and labels, so a future pass never looks current.
  - If WebGL context creation fails, render a clear status banner (Sky-Dome, Cloud/Doppler, PassCards, and Trace remain fully operable).
- **SkyDomeSvg**: north at top, east at left (looking up), rings at 0°, 30°, 60°, solid sunlit and dashed eclipsed segments, AOS, culmination and LOS markers.
- **CloudDopplerSvg**: pure SVG, hourly cloud bars with pass markers and cloud limit, plus the Doppler curve for the selected pass.
- **PassCards**: selecting a card updates globe, sky dome, chart, and highlights the scoring step.
- **LlmIoPanel**: full-width, scrollable box at the bottom of the page, below the orbital instruments, listing every Gemini call from `llm_request`/`llm_response`: the prompt (system instruction once, then only new messages, each labelled as user question, tool result, SkyWatch instruction or the model's previous reply) and the response with thought summary, latency and token counts. A Readable/Exact text toggle switches between indented `key: value` rendering of JSON and the exact text sent. It follows new calls while scrolled to the bottom. Hidden for runs recorded without these events.
- **TracePanel**: step cards with tool name, status (`OK`, `ERROR`, `SELF-CORRECTED`, `FINAL`), latency, thought, a native `<details open>` "Full reasoning" block with Gemini's thought summary when present, summary, and native `<details>` for JSON. Final card shows clickable `[step_N]` evidence pills.
- **BareLlmDiff**: side-by-side panel displaying the bare LLM's raw response alongside SkyWatch's structured pass metrics and tool provenance.
- **AlertsPanel**: watchers, recent deliveries, `ntfy` slug validation, Simulate trigger, and explicit Test push, with labelled banners.
- **ExportDialog**: native `<dialog>` with tabs for `run.jsonl`, `transcript.md`, README tool matrix, and a download button.
- Accessibility: semantic landmarks, one `h1`, no colour-only state (every status has a text badge), 12 px minimum text, `prefers-reduced-motion` respected, keyboard operable.

## 8. Grading deliverables and demo runbook

### Export bundle (`logs/run_<id>.*`)

- Auto-written on run completion (and downloadable via `/api/runs/{id}/export`):
  - `run_<id>.jsonl`: one line per step with `run_id`, `step`, `model`, redacted `prompt_sent`, `raw_llm_response`, parsed call, tool result, status, `self_corrected`, latency, timestamps.
  - `run_<id>.md`: readable transcript (query, each thought, tool call, result, bare comparison if enabled, final answer, evidence).
  - README tool matrix generated from runs in `logs/`: example, tools used, self-correction count.

### Presets

| `preset_id` | Prompt | Shows |
|---|---|---|
| `iss-optical-pune` | `"Find the best naked-eye ISS pass from Pune in the next 72 hours, avoiding clouds and daylight."` | Name ambiguity (`ISS`), recovery with NORAD 25544, optical ranking |
| `iss-radio-doppler` | `"Which ISS pass over Pune in the next 72 hours is best for the 145.800 MHz radio downlink, and what Doppler shift should I expect?"` | Radio mode (works in daylight/cloud), Doppler curve |
| `strict-cloud-recovery` | `"Find an ISS pass over Pune in the next 72 hours above 65 degrees elevation with less than 5% cloud cover."` | `NO_QUALIFYING_PASSES`, open constraint relaxation |
| `pass-countdown-alert` | `"Find the best ISS pass over Pune in the next 72 hours and arm an alert 15 minutes before it rises via ntfy."` | Config/validation recovery (if `ntfy` unconfigured) or armed watcher |

Presets are real prompts, not canned outputs; if live sky conditions happen not to trigger a recovery during filming, show a clearly labelled saved replay.

### Suggested 3 to 4 minute video

1. Live `iss-optical-pune` run with trace streaming, showing ambiguity recovery and synchronized globe/sky-dome updates.
2. Toggle Bare LLM comparison and contrast the ungrounded text against SkyWatch's SGP4 + Open-Meteo metrics.
3. Run `iss-radio-doppler` to demonstrate radio mode and Doppler shift curve.
4. Arm an alert, click **Simulate trigger** (labelled in-app alert), and optionally click **Test push** to show a live `ntfy` notification on a phone.
5. Open **Export grading bundle** and show the auto-generated files in `logs/`.

Save at least one verified live run to `logs/` before recording as a labelled replay backup.

## 9. Verification plan

### Backend tests (`pytest`)

1. **Orbital regression & independent cross-check:**
   - Frozen ISS TLE over a fixed 72 h interval across three valid quadrants — **Pune (`18.52°N, 73.86°E`), Santiago (`-33.45°S, -70.67°W`), and London (`51.51°N, -0.13°W`)** — verified against an independent raw-`sgp4` TEME→ECEF→ENU implementation (AOS/LOS ±5 s, max elevation ±0.15°, azimuth ±0.3° away from zenith; Doppler positive before closest approach, `|range_rate| < 0.1 km/s` at culmination, zero crossing at minimum range).
   - **Zero-pass & boundary edge cases:** Tromsø (`69.65°N, 18.96°E`) returns 0 ISS passes ≥ 5° (`NO_QUALIFYING_PASSES`); clipped pass at `t0`/`t1`; GEO always-above-horizon case.
2. **Solar & shadow tests:** Meeus solar position checked against Meeus Example 25.a; bisected shadow entry/exit within ±2 s on a frozen eclipse-transition pass using `frame_xyz(true_equator_and_equinox_of_date)`.
3. **Tools & partial failures:** Valid path + every error code (`AMBIGUOUS_TARGET`, `VALIDATION_ERROR`, `NO_MATCH`, `NO_QUALIFYING_PASSES`, `ARTIFACT_NOT_FOUND`, `DUPLICATE_CALL`, `UPSTREAM_UNAVAILABLE`), lax coercion (`"72"`), `extra="forbid"`, CelesTrak HTTP 404 plain-text `No GP data found`, geocoding country filter + `candidate_id`, mocked NOAA outage with valid Open-Meteo data (and reverse).
4. **Agent loop (mocked LLM):** happy path, ambiguity recovery (`self_corrected=True`), mixed envelope rejection, trailing-garbage rejection, 2-retry format cap, duplicate-call blocking vs. retry after `UPSTREAM_UNAVAILABLE`, final-iteration reserve & failure, `response.text=None`, dropped `evidence_refs`.
5. **SSE & bare-LLM timing:** Event committed during reconnect catch-up with `Last-Event-ID` loses zero events and emits no duplicates; delayed bare-LLM task settles before the single terminal event.
6. **Watcher & dedupe:** Two successive qualifying episodes per recurring rule, restart during an active episode, `sim:` alert followed by real alert, unique delivery claim.
7. **Security:** Arbitrary URL and redirect rejected, Discord `.env`-only enforcement, secrets/topics scrubbed from logs and exports.

### Live checks (need the user's key)

1. Model smoke test & live benchmark: `backend/scripts/smoke_gemini.py` and `backend/scripts/compare_models.py` confirmed JSON mode without `response_schema` works reliably on `gemini-3.8-flash` (default) and `gemini-helium`.
2. End to end run of each preset, then export and inspect the bundle.

### Frontend checks

`npm run typecheck`, `npm run build`, and a live browser check of the layout, 3D globe, sky dome, cloud/Doppler chart, trace streaming, alerts, export dialog, and replay.

## 10. Phased plan

| Phase | Scope | Done when |
|---|---|---|
| 1 | `uv` backend skeleton, SQLite and cache, orbital engine, 6 tools with unit tests, `gemini-helium` smoke test | Tests pass, model ID confirmed or replaced |
| 2 | ReAct loop, bare LLM runner, buffered SSE, watcher, ntfy and Discord push, export | Loop tests pass, a CLI run produces a valid bundle |
| 3 | React frontend, globe, SVG panels, trace, alerts, export dialog | Matches the mockup, builds cleanly |
| 4 | Live end-to-end runs, saved logs, README tool matrix, polish | All four presets run live, logs committed |

## 11. Resolved items

- Confirmed `gemini-3.8-flash` (default) and `gemini-helium` live against the AI Studio key (`backend/scripts/compare_models.py`).
- Bundled NASA Earth Observatory Black Marble night texture at `frontend/public/textures/earth-night.jpg` (236 KB, public domain, attributed in `README.md`).
- Committed `logs/` contain Pune-only preset runs with all secrets/topics scrubbed.
- Scoring weights are defined as named constants in `backend/app/tools/scoring.py` and documented in `README.md`.
