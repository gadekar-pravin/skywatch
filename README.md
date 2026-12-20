# SkyWatch Mission Control

An agentic AI satellite observation planner built with a multi-step ReAct JSON loop (`google-genai`), deterministic SGP4 orbital propagation (`skyfield` + `sgp4`), Earth-shadow geometry, live cloud and space-weather APIs, persistent background alerts, and an interactive 3D Mission Control UI (`globe.gl` + SVG sky-dome and Doppler telemetry).

Built for TSAI EAG-V4 Assignment 3. See [`SPEC.md`](SPEC.md) for the full technical specification.

**Source code:** <https://github.com/gadekar-pravin/skywatch>

**Live replay site:** <https://skywatch.pravingadekar.com> plays back the saved agent runs step by step (reasoning chain, tool calls and results, final answer, passes, globe and sky dome). It is read-only: it needs no backend or API key, so new missions, alerts and the live ISS ticker are off. See [Publish the replay site](#4-optional-publish-the-read-only-replay-site) to update it.

## Why a Bare LLM Cannot Do This Alone

| Task | Bare LLM | SkyWatch Agent |
|---|---|---|
| Satellite rise/peak/set times, azimuth, elevation | Cannot run SGP4; refuses or fabricates times | Fetches live CelesTrak TLEs and propagates exact topocentric passes |
| Eclipse transitions (Earth's shadow) | No 3D Sun-Earth-satellite geometry | Computes Meeus solar vector + cylindrical shadow crossings (1 s numerical bisection tolerance) |
| Cloud cover at exact pass hour | No live weather forecast | Aligns Open-Meteo hourly `cloud_cover` & `visibility` to UTC pass times |
| RF Doppler shift (e.g. 145.800 MHz) | Cannot compute radial velocity (`range_rate`) | Computes first-order Doppler curve from AOS through closest approach to LOS |
| Background alerts ("notify me 15 min before rise") | Stateless single response | Persists SQLite alert rules with a live `asyncio` watcher + optional `ntfy.sh` / Discord push |

## Custom Tools (6 Domain Tools)

Every tool validates inputs with strict Pydantic schemas (`extra="forbid"`, unit bounds, lax numeric coercion) and returns either a grounded artifact (`geo_N`, `tle_N`, `pass_N`, `wx_N`, `score_N`, `alert_N`) or a structured error envelope (`AMBIGUOUS_TARGET`, `VALIDATION_ERROR`, `NO_MATCH`, `NO_QUALIFYING_PASSES`, `ARTIFACT_NOT_FOUND`, `DUPLICATE_CALL`, `UPSTREAM_UNAVAILABLE`) with recovery hints so the agent can self-correct visibly in the trace.

| # | Tool | Purpose | Artifact |
|---|---|---|---|
| 1 | `geocode_location` | Resolves place names via Open-Meteo Geocoding with country filtering and `candidate_id` disambiguation | `geo_N` |
| 2 | `resolve_and_fetch_tle` | Searches CelesTrak GP elements, catches name ambiguity (e.g. `"ISS"` matches 18 objects), caches TLEs in SQLite, falls back to bundled TLEs if offline | `tle_N` |
| 3 | `predict_satellite_passes` | Runs SGP4 propagation (`skyfield` builtin timescale), observer sun altitude, Earth-shadow sunlit fraction/transitions, sky-dome arc, ground track, and optional RF Doppler curve | `pass_N` |
| 4 | `get_sky_weather_and_space_weather` | Fetches Open-Meteo hourly cloud cover/visibility aligned to `pass_N` plus latest observed NOAA SWPC planetary Kp index | `wx_N` |
| 5 | `score_viewing_windows` | Filters and scores passes in `optical` (dark sky + sunlit satellite + cloud limit) or `radio` (elevation + duration) mode without silently relaxing user constraints | `score_N` |
| 6 | `create_sky_alert` | Arms persistent `pass_countdown`, `live_proximity`, or `kp_threshold` rules in SQLite (`in_app`, server-configured `ntfy`, or `.env`-only `discord`) | `alert_N` |

### Scoring Weights (`backend/app/tools/scoring.py`)

- **Optical mode** (requires observer sun altitude ≤ −6°, `sunlit_fraction > 0`, and `cloud_cover_pct <= max_cloud_pct`):
  - Max elevation (`max_elevation_deg / 80°`, capped at 1.0): **40%** (`OPTICAL_WEIGHT_ELEVATION = 0.40`)
  - Clear sky (`1 - cloud_cover_pct / 100`): **30%** (`OPTICAL_WEIGHT_CLEAR_SKY = 0.30`)
  - Sunlit fraction (`sunlit_fraction`): **20%** (`OPTICAL_WEIGHT_SUNLIT = 0.20`)
  - Sky darkness (`(-sun_alt - 6°) / 12°`, clamped to `[0, 1]`): **10%** (`OPTICAL_WEIGHT_DARKNESS = 0.10`)
  - Evening bonus (`prefer_evening=True`, 18:00–23:00 local): **+5.0 points** (total capped at 100.0)
- **Radio mode** (ignores daylight and cloud cover):
  - Max elevation (`min(1, max_elevation_deg / 80°) × 65`) + pass duration (`min(1, duration_seconds / 600) × 35`), capped at 100.0.

## Tools Used per Example (Live Grading Logs)

All four curated presets were executed live on 20 Dec 2026 against `gemini-3.8-flash` (the verified default model; `gemini-helium` is also selectable in the UI) and auto-exported to [`logs/`](logs/) with secret redaction verified. Each transcript includes Gemini's native thought summary for every step that returned one, shown in the UI as a Full reasoning panel, and each run records every prompt and reply sent to Gemini, shown in the LLM Prompt & Response panel.

| Run ID | Model | Example Query | Tools Used | Self-Corrections |
|---|---|---|---|---|
| `run_20261220_053247_6d9a15` | `gemini-3.8-flash` | Find the best naked-eye ISS pass from Pune in the next 72 hours, avoiding clo... | geocode_location, resolve_and_fetch_tle, predict_satellite_passes, get_sky_weather_and_space_weather, score_viewing_windows | 0 |
| `run_20261220_053314_777325` | `gemini-3.8-flash` | Which ISS pass over Pune in the next 72 hours is best for the 145.800 MHz rad... | geocode_location, resolve_and_fetch_tle, predict_satellite_passes, score_viewing_windows | 1 |
| `run_20261220_053338_b00c96` | `gemini-3.8-flash` | Find an ISS pass over Pune in the next 72 hours above 65 degrees elevation wi... | geocode_location, resolve_and_fetch_tle, predict_satellite_passes, get_sky_weather_and_space_weather, score_viewing_windows | 0 |
| `run_20261220_053402_ad9126` | `gemini-3.8-flash` | Find the best ISS pass over Pune in the next 72 hours and arm an alert 15 min... | geocode_location, resolve_and_fetch_tle, predict_satellite_passes, get_sky_weather_and_space_weather, score_viewing_windows, create_sky_alert | 3 |

### Transcript & JSONL Links

- **Preset 1 — Optical ISS pass over Pune (+ Bare LLM comparison):** [Transcript (.md)](logs/run_20261220_053247_6d9a15.md) · [Raw steps (.jsonl)](logs/run_20261220_053247_6d9a15.jsonl)
  - Propagated 10 passes, found none visible (6 in daylight, 4 with the ISS fully eclipsed, `sunlit_fraction = 0.0`, under 73–100% cloud), reported that instead of guessing, and contrasted the exact geometry/cloud data against the ungrounded bare LLM reply.
- **Preset 2 — ISS 145.800 MHz RF Doppler (+ Bare LLM comparison):** [Transcript (.md)](logs/run_20261220_053314_777325.md) · [Raw steps (.jsonl)](logs/run_20261220_053314_777325.jsonl)
  - Self-corrected the ambiguous `"ISS"` lookup (`AMBIGUOUS_TARGET` → `norad_id=25544`), skipped weather intelligently for radio mode and identified top pass `P6` (83.47° max elevation, +3.31 kHz at AOS → ~0.00 kHz at closest approach → −3.31 kHz at LOS).
- **Preset 3 — Strict elevation + cloud constraint recovery:** [Transcript (.md)](logs/run_20261220_053338_b00c96.md) · [Raw steps (.jsonl)](logs/run_20261220_053338_b00c96.jsonl)
  - Predicted passes at 65° to find the 2 qualifying-elevation passes, checked their cloud cover (100% and 73%), scored them with the < 5% cloud limit (`NO_QUALIFYING_PASSES`), and reported exact per-pass cloud/eclipse/daylight reasons why neither qualifies, without silently relaxing constraints.
- **Preset 4 — Alert arming with 3 live self-corrections:** [Transcript (.md)](logs/run_20261220_053402_ad9126.md) · [Raw steps (.jsonl)](logs/run_20261220_053402_ad9126.jsonl)
  - Self-corrected 3 times in one run: `"ISS"` ambiguity (`AMBIGUOUS_TARGET` → `norad_id=25544`), zero optical survivors (`NO_QUALIFYING_PASSES` → radio mode fallback), and unconfigured `ntfy` (`VALIDATION_ERROR` → `in_app` channel fallback) to arm a T−15 min countdown watcher.

## Architecture

- **Backend (`backend/`):** Python 3.13 + `uv`, FastAPI, async `google-genai` ReAct loop (full multi-turn `types.Content` history on every iteration, `response_mime_type="application/json"`, strict `raw_decode` parser), `skyfield` (`load.timescale(builtin=True)`) + C-accelerated `sgp4`, Meeus Ch. 25 solar/shadow geometry, SQLite (`aiosqlite`, WAL mode) for runs/events/artifacts/cache/alerts, buffered SSE (`Last-Event-ID`), and a background `asyncio` 1 Hz satellite tracker & 5 s alert watcher.
- **Frontend (`frontend/`):** React 19, TypeScript, Vite 6 (same-origin `/api` proxy, no permissive CORS), Tailwind CSS v4. The page reads question → reasoning → answer → evidence. At the top is a mission command bar with preset chips. Next comes the agent reasoning chain (each step shows its Thought, the Action with the tool's arguments, and the Observation), ending in the final answer, rendered as Markdown with `[step_N]` evidence links and pass IDs (`P8`) that select that pass in the pass table. On screens at least 1280 px wide, a sticky vertical agent flow graph (`@xyflow/react`) sits beside the chain: it shows how artifacts flow between tools and outlines the step being read; narrower screens show a compact step strip instead. The Bare LLM comparison (on by default) follows the chain. Below the answer are the instruments: a ranked pass table with score bars and the cloud/Doppler charts (open by default), beside a `globe.gl` 3D globe and a pure SVG sky dome. The Watchers & Alerts drawer and the Export grading bundle `<dialog>` open from the header, and replays play at 1x by default, which follows the recorded timing of the live run. Live and replay modes share `runReducer`, and `VITE_STATIC_REPLAY=1` builds the read-only replay site.

## Quick Start

### Prerequisites

- Python 3.12+ and [`uv`](https://docs.astral.sh/uv/)
- Node.js 20+ and `npm`
- A Gemini AI Studio API key (`GEMINI_API_KEY`)

### 1. Configure environment

```bash
cp .env.example .env
# Edit .env and set GEMINI_API_KEY=<your-key>
# Optional: NTFY_TOPIC=<slug> or DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
```

### 2. Start the backend (single worker, localhost only)

```bash
cd backend
uv sync
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

> Do not pass `--reload` or `--workers > 1` when running the background alert watcher or recording a demo.

### 3. Start the frontend

```bash
cd frontend
npm install
npm run dev -- --host 127.0.0.1 --port 5173
```

Open `http://127.0.0.1:5173` in your browser.

### 4. Optional: publish the read-only replay site

The live replay site (<https://skywatch.pravingadekar.com>) is a static build of the frontend plus the saved runs as JSON files. It is deployed as an assets-only Cloudflare Worker named `skywatch-replay`, which is also reachable at <https://skywatch-replay.pbgadekar.workers.dev>.

**Build it.** From the repo root, with the backend running on `127.0.0.1:8000` (the export reads the saved runs through its API):

```bash
(cd frontend && npm run build:replay)
(cd backend && uv run python scripts/export_static_replays.py ../frontend/dist-replay)
```

`build:replay` builds the UI with `VITE_STATIC_REPLAY=1` into `frontend/dist-replay/`. The export script then copies every saved run (replay events and grading exports) into `frontend/dist-replay/data/`. It deletes that folder and exits with an error if the Gemini key, Discord webhook or ntfy topic appears in any file.

**Deploy it** with the Cloudflare CLI ([`cf`](https://developers.cloudflare.com/cf/), needs Node.js). The Worker name, the `skywatch.pravingadekar.com` custom domain and the `workers.dev` URL are set in [`deploy/replay-site/cloudflare.config.ts`](deploy/replay-site/cloudflare.config.ts):

```bash
cd deploy/replay-site
npm install                                       # once: installs cf for the config file
npx cf auth login                                 # once; check with: npx cf auth whoami
npx cf deploy ../../frontend/dist-replay --dry-run  # checks the upload without publishing
npx cf deploy ../../frontend/dist-replay
```

On the first deploy Cloudflare creates the DNS record and HTTPS certificate for the custom domain; the domain's zone must be in the same Cloudflare account.

The site is public to anyone with the link. To publish new runs, repeat both steps: the URL stays the same. `frontend/dist-replay/` is any static site, so it can also be uploaded to another static host (Netlify, GitHub Pages and similar) as is.

## Verification & Tests

```bash
# Backend unit, orbital cross-check, tool error, agent loop, SSE, watcher, and security tests
cd backend
uv run pytest -v

# Frontend TypeScript check and production bundle build
cd ../frontend
npm run typecheck
npm run build
```

## 3–4 Minute YouTube Demo Runbook

1. **Mission Control overview (20 s):** Show `http://127.0.0.1:5173` and explain the layout: the mission command bar on top, the vertical agent flow graph beside the reasoning chain it maps, and below the answer the instruments (ranked passes, cloud/Doppler, and the 3D globe tracking the live ISS marker at 1 Hz beside the sky dome).
2. **Optical pass + Bare LLM contrast (60 s):** With **Compare bare LLM** on (the default), run Preset 1 (**Best naked-eye ISS pass (Pune)**), watch each step's thought, tool call and result stream into the reasoning chain, click a pass ID in the final answer (or a row in the pass table) to sync the Globe/Sky-Dome/Cloud chart, click evidence step links under the final answer, and contrast the no-tools reply against SkyWatch's SGP4 + shadow + cloud metrics.
3. **Radio Doppler mode (45 s):** Run Preset 2 (**ISS radio pass & Doppler (145.8 MHz)**) to show the agent skipping weather in radio mode and plotting the S-curve RF Doppler shift from +3.3 kHz to −3.3 kHz.
4. **Self-correction + Background Alert (50 s):** Run Preset 4 (**Best ISS pass + 15-min reminder**) to highlight live `SELF-CORRECTED` badges (`ISS` disambiguation, optical→radio, unconfigured `ntfy`→`in_app`), see the armed count on the header's **Alerts** button, open the **Watchers & Alerts** drawer, and click **Simulate trigger** (or **Test ntfy push** if a topic slug is configured).
5. **Replay & Grading Export (30 s):** Click **Export grading bundle** to show `run.jsonl`, `transcript.md`, and the auto-generated README tool matrix, then pick a run from **Replay saved run…** to show deterministic `REPLAY` playback (the same playback the public replay site uses).

## Scientific Disclaimers & Asset Attribution

- **Optical visibility:** Indicates *potential* naked-eye visibility (dark observer sky, sunlit satellite, low cloud cover); apparent visual magnitude/brightness is not modelled.
- **RF Doppler:** First-order radial-velocity estimate (`Δf = -f₀ · v_r / c`).
- **Space weather (Kp):** NOAA SWPC Kp is the latest observed 3-hour planetary geomagnetic index, not a 72-hour forecast.
- **Earth texture (`frontend/public/textures/earth-night.jpg`):** NASA Earth Observatory *Black Marble* night Earth map (public domain, bundled locally with zero external CDN dependencies).
