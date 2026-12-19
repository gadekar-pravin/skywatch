# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

SkyWatch: a FastAPI backend (`backend/`, Python + uv) runs a Gemini ReAct agent over 6 orbital/weather tools and streams it over SSE to a React 19 + Vite UI (`frontend/`, npm). `SPEC.md` is the source of truth for behaviour; check it before changing agent, tool, SSE or alert semantics.

## Running
- Backend, from `backend/`: `uv run uvicorn app.main:app --host 127.0.0.1 --port 8000`. Always run a single worker without `--reload`: the satellite tracker and alert watcher run in-process.
- Frontend, from `frontend/`: `npm run dev -- --host 127.0.0.1 --port 5173`. Vite proxies `/api` to port 8000. Don't add CORS middleware or bind to `0.0.0.0`.
- Settings load from the repo-root `.env`, not `backend/.env` (see `.env.example`). `GEMINI_API_KEY` is required. `SKYWATCH_LOGS_DIR` is also read but isn't in `.env.example`.
- Read-only replay site (public at https://skywatch.pravingadekar.com): `npm run build:replay` in `frontend/` builds with `VITE_STATIC_REPLAY=1` into `frontend/dist-replay/`; then, with the backend running, `uv run python scripts/export_static_replays.py ../frontend/dist-replay` in `backend/` copies every saved run into it and aborts if a configured secret appears. Deploy from `deploy/replay-site/` with `npx cf deploy ../../frontend/dist-replay` (Worker name and custom domain are in its `cloudflare.config.ts`). README "publish the read-only replay site" has the full steps.

## Checks
- Backend, from `backend/`: `uv run pytest -v`. To run one test: `uv run pytest tests/test_tools.py::<name> -v`. Tests mock HTTP with `respx` and the LLM with stubs, so they need no network or API key.
- Only `scripts/smoke_gemini.py` and `scripts/compare_models.py` call Gemini for real.
- Frontend, from `frontend/`: `npm run typecheck` and `npm run build` (TS strict, `noUnusedLocals`/`noUnusedParameters`).
- Backend lint, from `backend/`: `uv run ruff check .` (config is in `pyproject.toml`, and `E501` is off). It passes cleanly, so keep it that way. The frontend has no linter, and neither side has a formatter. Match the surrounding style.

## Rules the code depends on
- Tool and request argument models use `ConfigDict(extra="forbid")` with `Field` bounds.
- Tools return an artifact or an error from `make_error`, using only these codes: `AMBIGUOUS_TARGET`, `VALIDATION_ERROR`, `NO_MATCH`, `NO_QUALIFYING_PASSES`, `ARTIFACT_NOT_FOUND`, `DUPLICATE_CALL`, `UPSTREAM_UNAVAILABLE`. Each error includes a recovery hint.
- Artifact IDs are per-run: `geo_N`, `tle_N`, `pass_N`, `wx_N`, `score_N`, `alert_N`. Step IDs `step_N` are assigned by the server.
- Never relax a user constraint silently. Tools may suggest a relaxation, and the final answer must state it.
- SSE events are saved to `run_events` before they are published. Each run ends with exactly one terminal event (`run_completed` or `run_failed`).
- The LLM only chooses an alert `channel`. ntfy topics and Discord webhooks come from server config, and `SecretRedactor` scrubs them, along with API keys, from logs, SSE, exports and prompts.
- Scoring weights are named constants in `backend/app/tools/scoring.py` and are also listed in `README.md`. Update both together.
- Open-Meteo hourly times are naive UTC: attach `timezone.utc`. Keep null values as null; never coerce them to 0.
- The frontend's live and replay modes share `src/state/runReducer.ts`. Change it with both in mind.
- `src/api.ts` serves two builds. When `IS_STATIC_REPLAY` is set there is no backend: data comes from static JSON under `data/`, and calls that need the server reject or return empty. Give every new API function a static-mode branch, and hide live-only controls in `App.tsx` behind `!IS_STATIC_REPLAY`.

## Repo etiquette
- Commit directly to `main`. `origin` is the public GitHub repo `gadekar-pravin/skywatch`, so anything pushed is public; push only when asked. There is no CI.
- `logs/` is gitignored, but the 4 graded runs that README.md links to are still tracked. New runs stay local unless someone runs `git add -f`. All logs must stay redacted.
- `design-handoff/` is a gitignored temporary bundle, not source. Don't edit it.
- Redeploying the replay site publishes every saved run to a public URL. Only deploy when asked, and only data written by the export script (it runs the secret check).
