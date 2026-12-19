from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from typing import Any, Literal

import httpx
from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from app.agent.loop import AgentRunner, LLMBackend
from app.agent.prompts import get_presets
from app.config import Settings, load_settings
from app.db import Database, utc_now_iso
from app.export.bundle import (
    build_readme_tool_matrix,
    render_run_jsonl,
    render_run_markdown,
)
from app.monitor.watcher import BackgroundWatcher
from app.security import SecretRedactor, validate_discord_webhook, validate_ntfy_topic
from app.tools.registry import ToolRegistry

SELECTABLE_MODELS = ["gemini-3.8-flash", "gemini-helium"]


class CreateRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    prompt: str = Field(..., min_length=1, max_length=2000)
    compare_bare_llm: bool = False
    preset_id: str | None = None
    model: str | None = None


class SimulateAlertRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    alert_id: str | None = None


class TestPushRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    channel: Literal["ntfy", "discord"] = "ntfy"


class NotificationSettingsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ntfy_topic: str = Field(default="", max_length=64)


def _format_sse(event_id: int | None, event_type: str, data: dict[str, Any]) -> str:
    lines: list[str] = []
    if event_id is not None:
        lines.append(f"id: {event_id}")
    lines.append(f"event: {event_type}")
    lines.append(f"data: {json.dumps(data, ensure_ascii=False)}")
    return "\n".join(lines) + "\n\n"


def create_app(
    *,
    settings: Settings | None = None,
    llm_backend: LLMBackend | None = None,
    start_watcher: bool = True,
) -> FastAPI:
    cfg = settings or load_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        db = Database(cfg.resolved_db_path)
        await db.connect()
        await db.mark_stale_runs_failed()

        stored_ntfy = await db.resolve_ntfy_topic(cfg.ntfy_topic)
        redactor = SecretRedactor(
            api_key=cfg.gemini_api_key,
            discord_webhook_url=cfg.discord_webhook_url,
            ntfy_topic=stored_ntfy,
        )
        http = httpx.AsyncClient(headers={"User-Agent": cfg.user_agent})
        registry = ToolRegistry()
        watcher = BackgroundWatcher(db=db, http=http, settings=cfg, redactor=redactor)
        runner = AgentRunner(
            db=db,
            http=http,
            settings=cfg,
            registry=registry,
            redactor=redactor,
            llm_backend=llm_backend,
            on_tle_resolved=watcher.set_tracked_satellite,
        )

        app.state.settings = cfg
        app.state.db = db
        app.state.http = http
        app.state.redactor = redactor
        app.state.registry = registry
        app.state.runner = runner
        app.state.watcher = watcher

        if start_watcher:
            await watcher.start()
        try:
            yield
        finally:
            await runner.cancel_active()
            await watcher.stop()
            await http.aclose()
            await db.close()

    app = FastAPI(title="SkyWatch Mission Control API", version="0.1.0", lifespan=lifespan)

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "model": app.state.settings.gemini_model,
            "active_run_id": app.state.runner.active_run_id,
            "utc_now": utc_now_iso(),
        }

    @app.get("/api/presets")
    async def list_presets() -> dict[str, Any]:
        models = list(SELECTABLE_MODELS)
        if app.state.settings.gemini_model not in models:
            models.insert(0, app.state.settings.gemini_model)
        return {
            "default_model": app.state.settings.gemini_model,
            "models": models,
            "presets": get_presets(),
        }

    @app.post("/api/runs")
    async def create_run(body: CreateRunRequest) -> dict[str, Any]:
        cleaned_prompt = body.prompt.strip()
        if not cleaned_prompt:
            raise HTTPException(status_code=400, detail="Prompt cannot be empty.")
        allowed_models = set(SELECTABLE_MODELS) | {app.state.settings.gemini_model}
        if body.model is not None and body.model.strip() not in allowed_models:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported model '{body.model}'. Allowed: {sorted(allowed_models)}.",
            )
        runner: AgentRunner = app.state.runner
        try:
            run_id = await runner.start_run(
                prompt=cleaned_prompt,
                compare_bare_llm=body.compare_bare_llm,
                model=body.model,
            )
        except RuntimeError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {"run_id": run_id}

    @app.get("/api/runs")
    async def list_runs(limit: int = Query(default=30, ge=1, le=100)) -> dict[str, Any]:
        runs = await app.state.db.list_runs(limit=limit)
        return {"runs": runs}

    @app.get("/api/runs/{run_id}/stream")
    async def stream_run(
        run_id: str,
        request: Request,
        last_event_id_header: str | None = Header(default=None, alias="Last-Event-ID"),
        last_event_id_query: int | None = Query(default=None, alias="last_event_id"),
    ):
        db: Database = app.state.db
        run = await db.get_run(run_id)
        if run is None:
            raise HTTPException(status_code=404, detail=f"Run '{run_id}' not found.")

        cursor = 0
        if last_event_id_query is not None:
            cursor = max(0, last_event_id_query)
        elif last_event_id_header:
            try:
                cursor = max(0, int(last_event_id_header.strip()))
            except ValueError:
                cursor = 0

        runner: AgentRunner = app.state.runner
        bus = runner.get_bus(run_id)

        async def event_gen():
            # Subscribe BEFORE reading catch-up events so no event committed in between is lost
            live_q = None
            unsub = None
            if bus is not None:
                live_q, unsub = bus.subscribe()
            try:
                last_sent_seq = cursor
                backlog = await db.get_run_events(run_id, after_seq=cursor)
                terminal_seen = False
                for ev in backlog:
                    seq = int(ev["seq"])
                    if seq <= last_sent_seq:
                        continue
                    last_sent_seq = seq
                    yield _format_sse(seq, ev["type"], ev)
                    if ev["type"] in ("run_completed", "run_failed"):
                        terminal_seen = True
                if terminal_seen or live_q is None:
                    return

                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        ev = await asyncio.wait_for(live_q.get(), timeout=15.0)
                    except TimeoutError:
                        yield ": keep-alive\n\n"
                        continue
                    if ev is None:
                        break
                    seq = int(ev["seq"])
                    if seq <= last_sent_seq:
                        continue
                    last_sent_seq = seq
                    yield _format_sse(seq, ev["type"], ev)
                    if ev["type"] in ("run_completed", "run_failed"):
                        break
            finally:
                if unsub is not None:
                    unsub()

        return StreamingResponse(
            event_gen(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.get("/api/runs/{run_id}/replay")
    async def replay_run(run_id: str) -> dict[str, Any]:
        db: Database = app.state.db
        run = await db.get_run(run_id)
        if run is None:
            raise HTTPException(status_code=404, detail=f"Run '{run_id}' not found.")
        events = await db.get_run_events(run_id, after_seq=0)
        return {"run": run, "events": events}

    @app.get("/api/runs/{run_id}/export")
    async def export_run(
        run_id: str,
        format: Literal["jsonl", "md", "readme"] = Query(default="jsonl"),
    ):
        db: Database = app.state.db
        redactor: SecretRedactor = app.state.redactor
        logs_dir = app.state.settings.logs_dir

        if format == "readme":
            return PlainTextResponse(
                redactor.redact_text(build_readme_tool_matrix(logs_dir)),
                media_type="text/markdown",
            )

        run = await db.get_run(run_id)
        if run is None:
            raise HTTPException(status_code=404, detail=f"Run '{run_id}' not found.")

        file_path = logs_dir / f"{run_id}.{format}"
        if file_path.exists():
            content = redactor.redact_text(file_path.read_text(encoding="utf-8"))
        else:
            # Fallback render from persisted run_events
            events = await db.get_run_events(run_id, after_seq=0)
            records = [
                {
                    "run_id": run_id,
                    "step": ev.get("step_id") or f"seq_{ev['seq']}",
                    "query": run["prompt"],
                    "model": run["model"],
                    "kind": ev["type"],
                    "status": ev["type"].upper(),
                    "tool_name": ev["payload"].get("tool_name"),
                    "tool_result": ev["payload"].get("observation"),
                    "summary": ev["payload"].get("summary", ""),
                    "answer": ev["payload"].get("answer"),
                    "evidence_refs": ev["payload"].get("evidence_refs"),
                    "self_corrected": bool(ev["payload"].get("self_corrected", False)),
                    "timestamp": ev["ts"],
                }
                for ev in events
                if ev["type"] in ("tool_result", "tool_error", "final_answer", "format_error")
            ]
            if format == "jsonl":
                content = render_run_jsonl(records, redactor)
            else:
                bare_ev = next((e["payload"] for e in events if e["type"] == "bare_llm_result"), None)
                content = render_run_markdown(
                    run_id=run_id,
                    prompt=run["prompt"],
                    model=run["model"],
                    started_at=run["started_at"],
                    records=records,
                    bare_result=bare_ev,
                    redactor=redactor,
                )
        media = "application/x-ndjson" if format == "jsonl" else "text/markdown"
        return PlainTextResponse(content, media_type=media)

    @app.get("/api/alerts")
    async def list_alerts() -> dict[str, Any]:
        db: Database = app.state.db
        rules = await db.list_alert_rules(active_only=False)
        deliveries = await db.list_recent_deliveries(limit=25)
        return {"rules": rules, "deliveries": deliveries}

    @app.delete("/api/alerts/{alert_id}")
    async def delete_alert(alert_id: str) -> dict[str, Any]:
        deleted = await app.state.db.delete_alert_rule(alert_id)
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Alert '{alert_id}' not found.")
        return {"deleted": True, "alert_id": alert_id}

    @app.post("/api/alerts/simulate")
    async def simulate_alert(body: SimulateAlertRequest | None = None) -> dict[str, Any]:
        alert_id = body.alert_id if body else None
        return await app.state.watcher.simulate_alert(alert_id=alert_id)

    @app.post("/api/alerts/test-push")
    async def test_push(body: TestPushRequest) -> dict[str, Any]:
        try:
            return await app.state.watcher.send_test_push(body.channel)
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(status_code=502, detail=f"Outbound push network error: {exc}") from exc

    @app.get("/api/settings/notifications")
    async def get_notification_settings() -> dict[str, Any]:
        topic = await app.state.db.resolve_ntfy_topic(app.state.settings.ntfy_topic)
        discord_ok = False
        if app.state.settings.discord_webhook_url:
            try:
                validate_discord_webhook(app.state.settings.discord_webhook_url)
                discord_ok = True
            except ValueError:
                discord_ok = False
        return {
            "ntfy_topic": topic,
            "ntfy_configured": bool(topic),
            "discord_configured": discord_ok,
        }

    @app.put("/api/settings/notifications")
    async def update_notification_settings(body: NotificationSettingsRequest) -> dict[str, Any]:
        cleaned = body.ntfy_topic.strip()
        if cleaned:
            try:
                cleaned = validate_ntfy_topic(cleaned)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        await app.state.db.set_setting("ntfy_topic", cleaned)
        app.state.redactor.update_secrets(ntfy_topic=cleaned)
        return {
            "ntfy_topic": cleaned,
            "ntfy_configured": bool(cleaned),
        }

    @app.get("/api/monitor/stream")
    async def stream_monitor(request: Request):
        watcher: BackgroundWatcher = app.state.watcher

        async def mon_gen():
            q, unsub = watcher.subscribe()
            try:
                if watcher.latest_kp is not None:
                    yield _format_sse(
                        None,
                        "kp_update",
                        {"type": "kp_update", "ts": utc_now_iso(), "payload": watcher.latest_kp},
                    )
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        msg = await asyncio.wait_for(q.get(), timeout=15.0)
                    except TimeoutError:
                        yield ": keep-alive\n\n"
                        continue
                    yield _format_sse(None, msg["type"], msg)
            finally:
                unsub()

        return StreamingResponse(
            mon_gen(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    return app


app = create_app()
