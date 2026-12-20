from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Protocol

import httpx
from google import genai
from google.genai import types

from app.agent.parser import EnvelopeError, parse_react_envelope
from app.agent.prompts import build_bare_system_prompt, build_system_prompt
from app.config import Settings
from app.db import Database, utc_now_iso
from app.export.bundle import write_run_logs
from app.security import SecretRedactor
from app.tools.common import RunContext
from app.tools.registry import ToolRegistry

MAX_ITERATIONS = 12
MAX_CONSECUTIVE_FORMAT_RETRIES = 2
MAX_LLM_TRANSIENT_RETRIES = 3
LLM_CALL_TIMEOUT_S = 30.0
BARE_LLM_TIMEOUT_S = 30.0


@dataclass(frozen=True)
class LLMReply:
    """One agent-turn reply: the JSON envelope text plus Gemini's native thought summary, if any."""

    text: str | None
    thought_summary: str | None = None


class LLMBackend(Protocol):
    async def generate_json(
        self,
        *,
        model: str,
        system_instruction: str,
        contents: list[dict[str, str]],
        timeout_s: float = LLM_CALL_TIMEOUT_S,
    ) -> LLMReply: ...

    async def generate_text(
        self,
        *,
        model: str,
        system_instruction: str,
        contents: list[dict[str, str]],
        timeout_s: float = BARE_LLM_TIMEOUT_S,
    ) -> str | None: ...


def _is_transient_llm_error(exc: Exception) -> bool:
    if isinstance(exc, (asyncio.TimeoutError, TimeoutError, httpx.TimeoutException)):
        return True
    msg = str(exc).lower()
    return any(
        tok in msg
        for tok in ("429", "resource_exhausted", "500", "502", "503", "504", "unavailable", "deadline")
    )


class GeminiBackend:
    """Async Google GenAI SDK backend with bounded exponential backoff on transient errors."""

    def __init__(self, api_key: str) -> None:
        self._client = genai.Client(api_key=api_key)

    @staticmethod
    def _to_sdk_contents(contents: list[dict[str, str]]) -> list[types.Content]:
        return [
            types.Content(role=c["role"], parts=[types.Part.from_text(text=c["text"])])
            for c in contents
        ]

    async def _call_with_retry(
        self,
        *,
        model: str,
        contents: list[dict[str, str]],
        config: types.GenerateContentConfig,
        timeout_s: float,
    ) -> types.GenerateContentResponse | None:
        sdk_contents = self._to_sdk_contents(contents)
        last_exc: Exception | None = None
        for attempt in range(MAX_LLM_TRANSIENT_RETRIES):
            try:
                resp = await asyncio.wait_for(
                    self._client.aio.models.generate_content(
                        model=model, contents=sdk_contents, config=config
                    ),
                    timeout=timeout_s,
                )
                return resp
            except Exception as exc:
                last_exc = exc
                if not _is_transient_llm_error(exc) or attempt == MAX_LLM_TRANSIENT_RETRIES - 1:
                    raise
                await asyncio.sleep(1.5 * (2**attempt))
        if last_exc:
            raise last_exc
        return None

    @staticmethod
    def _thought_summary(resp: types.GenerateContentResponse) -> str | None:
        """Join the thought-summary parts; resp.text already excludes them."""
        if not resp.candidates or not resp.candidates[0].content:
            return None
        parts = resp.candidates[0].content.parts or []
        text = "\n\n".join(
            p.text.strip() for p in parts if p.thought is True and isinstance(p.text, str) and p.text.strip()
        )
        return text or None

    async def generate_json(
        self,
        *,
        model: str,
        system_instruction: str,
        contents: list[dict[str, str]],
        timeout_s: float = LLM_CALL_TIMEOUT_S,
    ) -> LLMReply:
        cfg = types.GenerateContentConfig(
            system_instruction=system_instruction,
            response_mime_type="application/json",
            temperature=0.1,
            # The API returns thought summaries only when available. Both
            # SELECTABLE_MODELS accept this (checked 2026-12-20).
            thinking_config=types.ThinkingConfig(include_thoughts=True),
        )
        resp = await self._call_with_retry(
            model=model, contents=contents, config=cfg, timeout_s=timeout_s
        )
        if resp is None:
            return LLMReply(text=None)
        return LLMReply(text=resp.text, thought_summary=self._thought_summary(resp))

    async def generate_text(
        self,
        *,
        model: str,
        system_instruction: str,
        contents: list[dict[str, str]],
        timeout_s: float = BARE_LLM_TIMEOUT_S,
    ) -> str | None:
        cfg = types.GenerateContentConfig(
            system_instruction=system_instruction,
            temperature=0.2,
        )
        resp = await self._call_with_retry(
            model=model, contents=contents, config=cfg, timeout_s=timeout_s
        )
        return resp.text if resp is not None else None


class RunEventBus:
    """Persists ordered SSE events to SQLite BEFORE publishing to live subscribers."""

    def __init__(self, run_id: str, db: Database, redactor: SecretRedactor) -> None:
        self.run_id = run_id
        self.db = db
        self.redactor = redactor
        self._lock = asyncio.Lock()
        self._seq = 0
        self._subscribers: set[asyncio.Queue[dict[str, Any] | None]] = set()
        self._closed = False

    def subscribe(self) -> tuple[asyncio.Queue[dict[str, Any] | None], Callable[[], None]]:
        q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        if self._closed:
            q.put_nowait(None)
        else:
            self._subscribers.add(q)

        def _unsub() -> None:
            self._subscribers.discard(q)

        return q, _unsub

    async def emit(
        self,
        event_type: str,
        payload: dict[str, Any],
        *,
        step_id: str | None = None,
    ) -> dict[str, Any]:
        async with self._lock:
            self._seq += 1
            seq = self._seq
            safe_payload = self.redactor.redact_obj(payload)
            envelope: dict[str, Any] = {
                "run_id": self.run_id,
                "seq": seq,
                "ts": utc_now_iso(),
                "type": event_type,
                "payload": safe_payload,
            }
            if step_id is not None:
                envelope["step_id"] = step_id
            # Persist BEFORE publishing so catch-up never misses an event
            await self.db.append_run_event(self.run_id, seq, event_type, envelope)
            for q in list(self._subscribers):
                q.put_nowait(envelope)
            return envelope

    async def close(self) -> None:
        async with self._lock:
            self._closed = True
            for q in list(self._subscribers):
                q.put_nowait(None)


@dataclass
class RunResult:
    run_id: str
    status: str
    answer: str | None
    total_steps: int
    self_corrections: int
    bare_result: dict[str, Any] | None


class AgentRunner:
    """Executes SkyWatch's explicit ReAct JSON agent loop with single-active-run guard."""

    def __init__(
        self,
        *,
        db: Database,
        http: httpx.AsyncClient,
        settings: Settings,
        registry: ToolRegistry,
        redactor: SecretRedactor,
        llm_backend: LLMBackend | None = None,
        on_tle_resolved: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self.db = db
        self.http = http
        self.settings = settings
        self.registry = registry
        self.redactor = redactor
        self._llm_override = llm_backend
        self.on_tle_resolved = on_tle_resolved

        self._start_lock = asyncio.Lock()
        self._active_run_id: str | None = None
        self._active_task: asyncio.Task[RunResult] | None = None
        self._buses: dict[str, RunEventBus] = {}

    @property
    def active_run_id(self) -> str | None:
        if self._active_task is not None and self._active_task.done():
            self._active_run_id = None
            self._active_task = None
        return self._active_run_id

    async def cancel_active(self) -> None:
        task = self._active_task
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self._active_task = None
        self._active_run_id = None

    def get_bus(self, run_id: str) -> RunEventBus | None:
        return self._buses.get(run_id)

    def _get_backend(self) -> LLMBackend:
        if self._llm_override is not None:
            return self._llm_override
        if not self.settings.gemini_api_key or self.settings.gemini_api_key.startswith("your-"):
            raise RuntimeError("GEMINI_API_KEY is not configured in .env")
        return GeminiBackend(self.settings.gemini_api_key)

    async def start_run(
        self,
        *,
        prompt: str,
        compare_bare_llm: bool = False,
        model: str | None = None,
        now_utc: datetime | None = None,
        max_iterations: int = MAX_ITERATIONS,
    ) -> str:
        async with self._start_lock:
            if self.active_run_id is not None:
                raise RuntimeError(f"Another run ({self.active_run_id}) is already in progress.")

            ts_slug = datetime.now(UTC).strftime("%Y%m%d_%H%M%S")
            run_id = f"run_{ts_slug}_{uuid.uuid4().hex[:6]}"
            chosen_model = (model or self.settings.gemini_model).strip()
            safe_prompt = self.redactor.redact_text(prompt)
            bus = RunEventBus(run_id, self.db, self.redactor)
            self._buses[run_id] = bus
            self._active_run_id = run_id
            self._active_task = None

            started_at = utc_now_iso()
            try:
                await self.db.create_run(run_id, safe_prompt, chosen_model, started_at)
            except Exception:
                self._active_run_id = None
                self._buses.pop(run_id, None)
                raise

            task = asyncio.create_task(
                self._execute_run(
                    run_id=run_id,
                    prompt=safe_prompt,
                    model=chosen_model,
                    compare_bare_llm=compare_bare_llm,
                    bus=bus,
                    started_at=started_at,
                    now_utc=now_utc,
                    max_iterations=max_iterations,
                )
            )
            self._active_task = task
            return run_id

    async def run_to_completion(
        self,
        *,
        prompt: str,
        compare_bare_llm: bool = False,
        model: str | None = None,
        now_utc: datetime | None = None,
        max_iterations: int = MAX_ITERATIONS,
    ) -> RunResult:
        await self.start_run(
            prompt=prompt,
            compare_bare_llm=compare_bare_llm,
            model=model,
            now_utc=now_utc,
            max_iterations=max_iterations,
        )
        assert self._active_task is not None
        return await self._active_task

    async def _run_bare_llm(
        self,
        *,
        backend: LLMBackend,
        model: str,
        prompt: str,
        utc_now_iso_str: str,
        bus: RunEventBus,
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        try:
            text = await asyncio.wait_for(
                backend.generate_text(
                    model=model,
                    system_instruction=build_bare_system_prompt(utc_now_iso_str),
                    contents=[{"role": "user", "text": prompt}],
                    timeout_s=BARE_LLM_TIMEOUT_S,
                ),
                timeout=BARE_LLM_TIMEOUT_S,
            )
            elapsed_ms = int((time.perf_counter() - t0) * 1000)
            if not text or not text.strip():
                result = {"status": "error", "text": "", "latency_ms": elapsed_ms, "error": "Empty bare LLM response"}
            else:
                result = {"status": "ok", "text": text.strip(), "latency_ms": elapsed_ms}
        except Exception as exc:
            elapsed_ms = int((time.perf_counter() - t0) * 1000)
            result = {
                "status": "error",
                "text": "",
                "latency_ms": elapsed_ms,
                "error": f"Bare LLM timeout ({BARE_LLM_TIMEOUT_S:g}s)" if isinstance(exc, asyncio.TimeoutError) else str(exc),
            }
        await bus.emit("bare_llm_result", result)
        return result

    async def _execute_run(
        self,
        *,
        run_id: str,
        prompt: str,
        model: str,
        compare_bare_llm: bool,
        bus: RunEventBus,
        started_at: str,
        now_utc: datetime | None,
        max_iterations: int,
    ) -> RunResult:
        t_run_start = time.perf_counter()
        frozen_now = now_utc or datetime.now(UTC)
        utc_now_iso_str = frozen_now.strftime("%Y-%m-%dT%H:%M:%SZ")
        system_prompt = build_system_prompt(self.registry, utc_now_iso_str)

        ctx = RunContext(
            run_id=run_id,
            db=self.db,
            http=self.http,
            settings=self.settings,
            now_utc=frozen_now,
        )
        contents: list[dict[str, str]] = [{"role": "user", "text": prompt}]
        log_records: list[dict[str, Any]] = []
        completed_steps: set[str] = set()
        # Successful (tool_name, canonical_args) -> (step_id, artifact_id)
        successful_calls: dict[tuple[str, str], tuple[str, str | None]] = {}
        # Retryable upstream failure counter per (tool_name, canonical_args)
        upstream_retries: dict[tuple[str, str], int] = {}
        # Tools that returned a tool_error and haven't yet had a subsequent success
        errored_tools: set[str] = set()

        step_counter = 0
        self_corrections = 0
        consecutive_format_errors = 0
        final_answer_text: str | None = None
        run_status = "failed"
        fail_code = "RUN_FAILED"
        fail_message = "Run did not complete."
        bare_task: asyncio.Task[dict[str, Any]] | None = None
        bare_deadline: float = 0.0
        bare_result: dict[str, Any] | None = None

        try:
            backend = self._get_backend()
            await bus.emit(
                "run_started",
                {
                    "prompt": prompt,
                    "model": model,
                    "utc_now": utc_now_iso_str,
                    "compare_bare_llm": compare_bare_llm,
                },
            )
            if compare_bare_llm:
                bare_deadline = time.monotonic() + BARE_LLM_TIMEOUT_S
                bare_task = asyncio.create_task(
                    self._run_bare_llm(
                        backend=backend,
                        model=model,
                        prompt=prompt,
                        utc_now_iso_str=utc_now_iso_str,
                        bus=bus,
                    )
                )

            for iteration in range(1, max_iterations + 1):
                await bus.emit(
                    "iteration_started",
                    {"iteration": iteration, "max_iterations": max_iterations},
                )
                is_final_turn = iteration == max_iterations
                if is_final_turn:
                    contents.append(
                        {
                            "role": "user",
                            "text": (
                                "Final step: produce the final answer JSON "
                                '{"thought": "...", "answer": "...", "evidence_refs": [...]} '
                                "from gathered evidence. Do not call another tool."
                            ),
                        }
                    )

                prompt_snapshot = {
                    "system_instruction": system_prompt,
                    "contents": [dict(c) for c in contents],
                }
                t_llm = time.perf_counter()
                try:
                    reply = await backend.generate_json(
                        model=model,
                        system_instruction=system_prompt,
                        contents=contents,
                        timeout_s=LLM_CALL_TIMEOUT_S,
                    )
                except Exception as exc:
                    fail_code = "LLM_ERROR"
                    fail_message = f"Gemini API call failed on iteration {iteration}: {exc}"
                    log_records.append(
                        {
                            "run_id": run_id,
                            "step": f"llm_error_{iteration}",
                            "query": prompt,
                            "model": model,
                            "kind": "llm_error",
                            "prompt_sent": prompt_snapshot,
                            "raw_llm_response": None,
                            "status": "ERROR",
                            "summary": fail_message,
                            "latency_ms": {"llm": int((time.perf_counter() - t_llm) * 1000), "tool": 0},
                            "timestamp": utc_now_iso(),
                        }
                    )
                    break
                llm_ms = int((time.perf_counter() - t_llm) * 1000)
                raw_text = reply.text
                thought_summary = reply.thought_summary
                thought_payload_extra = {"thought_summary": thought_summary} if thought_summary else {}

                try:
                    parsed = parse_react_envelope(raw_text)
                except EnvelopeError as exc:
                    consecutive_format_errors += 1
                    await bus.emit(
                        "format_error",
                        {
                            "iteration": iteration,
                            "reason": str(exc),
                            "retry_count": consecutive_format_errors,
                        },
                    )
                    log_records.append(
                        {
                            "run_id": run_id,
                            "step": f"format_error_{iteration}",
                            "query": prompt,
                            "model": model,
                            "kind": "format_error",
                            "prompt_sent": prompt_snapshot,
                            "raw_llm_response": raw_text,
                            "thought_summary": thought_summary,
                            "status": "FORMAT_ERROR",
                            "summary": str(exc),
                            "latency_ms": {"llm": llm_ms, "tool": 0},
                            "timestamp": utc_now_iso(),
                        }
                    )
                    if is_final_turn or consecutive_format_errors > MAX_CONSECUTIVE_FORMAT_RETRIES:
                        fail_code = "FORMAT_ERROR_LIMIT"
                        fail_message = f"Exceeded format retry limit: {exc}"
                        break
                    if raw_text:
                        contents.append({"role": "model", "text": raw_text})
                    contents.append(
                        {
                            "role": "user",
                            "text": (
                                f"Format error: {exc} Respond with ONLY one valid JSON object: "
                                'either {"thought": "...", "tool_name": "...", "tool_arguments": {...}} '
                                'or {"thought": "...", "answer": "...", "evidence_refs": [...]}.'
                            ),
                        }
                    )
                    continue

                # Valid envelope parsed -> reset consecutive format error streak
                consecutive_format_errors = 0

                if parsed.kind == "final":
                    step_counter += 1
                    step_id = f"step_{step_counter}"
                    await bus.emit(
                        "thought",
                        {
                            "step_id": step_id,
                            "iteration": iteration,
                            "thought": parsed.thought,
                            **thought_payload_extra,
                        },
                        step_id=step_id,
                    )
                    valid_refs = [r for r in parsed.evidence_refs if r in completed_steps]
                    dropped_refs = [r for r in parsed.evidence_refs if r not in completed_steps]
                    final_answer_text = parsed.answer
                    await bus.emit(
                        "final_answer",
                        {
                            "step_id": step_id,
                            "answer": final_answer_text,
                            "evidence_refs": valid_refs,
                            "dropped_refs": dropped_refs,
                        },
                        step_id=step_id,
                    )
                    log_records.append(
                        {
                            "run_id": run_id,
                            "step": step_id,
                            "query": prompt,
                            "model": model,
                            "kind": "final",
                            "thought": parsed.thought,
                            "thought_summary": thought_summary,
                            "answer": final_answer_text,
                            "evidence_refs": valid_refs,
                            "dropped_refs": dropped_refs,
                            "prompt_sent": prompt_snapshot,
                            "raw_llm_response": raw_text,
                            "status": "FINAL",
                            "self_corrected": False,
                            "latency_ms": {"llm": llm_ms, "tool": 0},
                            "timestamp": utc_now_iso(),
                        }
                    )
                    run_status = "completed"
                    break

                # Tool call on reserved final turn -> fail cleanly
                if is_final_turn:
                    fail_code = "MAX_ITERATIONS"
                    fail_message = (
                        f"Agent attempted tool '{parsed.tool_name}' on final reserved iteration "
                        f"{max_iterations} instead of returning a final answer."
                    )
                    log_records.append(
                        {
                            "run_id": run_id,
                            "step": f"max_iter_{iteration}",
                            "query": prompt,
                            "model": model,
                            "kind": "max_iterations",
                            "thought": parsed.thought,
                            "thought_summary": thought_summary,
                            "tool_name": parsed.tool_name,
                            "prompt_sent": prompt_snapshot,
                            "raw_llm_response": raw_text,
                            "status": "ERROR",
                            "summary": fail_message,
                            "latency_ms": {"llm": llm_ms, "tool": 0},
                            "timestamp": utc_now_iso(),
                        }
                    )
                    break

                step_counter += 1
                step_id = f"step_{step_counter}"
                tool_name = str(parsed.tool_name)
                tool_args = parsed.tool_arguments
                canonical_key = (tool_name, json.dumps(tool_args, sort_keys=True, separators=(",", ":")))

                await bus.emit(
                    "thought",
                    {
                        "step_id": step_id,
                        "iteration": iteration,
                        "thought": parsed.thought,
                        **thought_payload_extra,
                    },
                    step_id=step_id,
                )
                await bus.emit(
                    "tool_call",
                    {
                        "step_id": step_id,
                        "iteration": iteration,
                        "tool_name": tool_name,
                        "args": tool_args,
                    },
                    step_id=step_id,
                )
                contents.append({"role": "model", "text": raw_text or ""})

                # Duplicate-call guard (prior successful calls or exhausted upstream retry)
                t_tool = time.perf_counter()
                if canonical_key in successful_calls:
                    prev_step, prev_art = successful_calls[canonical_key]
                    obs = {
                        "status": "error",
                        "error": {
                            "code": "DUPLICATE_CALL",
                            "message": (
                                f"Identical call to '{tool_name}' already succeeded at {prev_step}"
                                + (f" (artifact '{prev_art}')" if prev_art else "")
                                + "."
                            ),
                            "hint": "Use the existing artifact/result from history instead of repeating the same call.",
                        },
                    }
                    tool_ms = int((time.perf_counter() - t_tool) * 1000)
                    summary = f"DUPLICATE_CALL: already succeeded at {prev_step}"
                    await bus.emit(
                        "tool_error",
                        {
                            "step_id": step_id,
                            "tool_name": tool_name,
                            "code": "DUPLICATE_CALL",
                            "summary": summary,
                            "observation": obs,
                            "latency_ms": tool_ms,
                        },
                        step_id=step_id,
                    )
                    contents.append({"role": "user", "text": f"[{step_id}] {json.dumps(obs)}"})
                    completed_steps.add(step_id)
                    log_records.append(
                        {
                            "run_id": run_id,
                            "step": step_id,
                            "query": prompt,
                            "model": model,
                            "kind": "tool_error",
                            "thought": parsed.thought,
                            "thought_summary": thought_summary,
                            "tool_name": tool_name,
                            "parsed_call": {"tool_name": tool_name, "tool_arguments": tool_args},
                            "tool_result": obs,
                            "summary": summary,
                            "prompt_sent": prompt_snapshot,
                            "raw_llm_response": raw_text,
                            "status": "ERROR",
                            "self_corrected": False,
                            "latency_ms": {"llm": llm_ms, "tool": tool_ms},
                            "timestamp": utc_now_iso(),
                        }
                    )
                    continue

                if upstream_retries.get(canonical_key, 0) >= 2:
                    obs = {
                        "status": "error",
                        "error": {
                            "code": "DUPLICATE_CALL",
                            "message": f"Retry limit reached for failing call '{tool_name}'.",
                            "hint": "Choose an alternative approach or inform the user of the upstream outage.",
                        },
                    }
                    tool_ms = int((time.perf_counter() - t_tool) * 1000)
                    summary = f"DUPLICATE_CALL: retry limit reached for {tool_name}"
                    await bus.emit(
                        "tool_error",
                        {
                            "step_id": step_id,
                            "tool_name": tool_name,
                            "code": "DUPLICATE_CALL",
                            "summary": summary,
                            "observation": obs,
                            "latency_ms": tool_ms,
                        },
                        step_id=step_id,
                    )
                    contents.append({"role": "user", "text": f"[{step_id}] {json.dumps(obs)}"})
                    completed_steps.add(step_id)
                    log_records.append(
                        {
                            "run_id": run_id,
                            "step": step_id,
                            "query": prompt,
                            "model": model,
                            "kind": "tool_error",
                            "thought": parsed.thought,
                            "thought_summary": thought_summary,
                            "tool_name": tool_name,
                            "parsed_call": {"tool_name": tool_name, "tool_arguments": tool_args},
                            "tool_result": obs,
                            "summary": summary,
                            "prompt_sent": prompt_snapshot,
                            "raw_llm_response": raw_text,
                            "status": "ERROR",
                            "self_corrected": False,
                            "latency_ms": {"llm": llm_ms, "tool": tool_ms},
                            "timestamp": utc_now_iso(),
                        }
                    )
                    continue

                # Execute tool via registry
                tool_out = await self.registry.dispatch(tool_name, tool_args, ctx)
                tool_ms = int((time.perf_counter() - t_tool) * 1000)
                completed_steps.add(step_id)

                if tool_out.is_error:
                    errored_tools.add(tool_name)
                    if tool_out.error_code == "UPSTREAM_UNAVAILABLE":
                        upstream_retries[canonical_key] = upstream_retries.get(canonical_key, 0) + 1
                    await bus.emit(
                        "tool_error",
                        {
                            "step_id": step_id,
                            "tool_name": tool_name,
                            "code": tool_out.error_code or "TOOL_ERROR",
                            "summary": tool_out.summary,
                            "observation": tool_out.observation,
                            "latency_ms": tool_ms,
                        },
                        step_id=step_id,
                    )
                    contents.append(
                        {"role": "user", "text": f"[{step_id}] {json.dumps(tool_out.observation)}"}
                    )
                    log_records.append(
                        {
                            "run_id": run_id,
                            "step": step_id,
                            "query": prompt,
                            "model": model,
                            "kind": "tool_error",
                            "thought": parsed.thought,
                            "thought_summary": thought_summary,
                            "tool_name": tool_name,
                            "parsed_call": {"tool_name": tool_name, "tool_arguments": tool_args},
                            "tool_result": tool_out.observation,
                            "summary": tool_out.summary,
                            "prompt_sent": prompt_snapshot,
                            "raw_llm_response": raw_text,
                            "status": "ERROR",
                            "self_corrected": False,
                            "latency_ms": {"llm": llm_ms, "tool": tool_ms},
                            "timestamp": utc_now_iso(),
                        }
                    )
                else:
                    was_self_corrected = tool_name in errored_tools
                    if was_self_corrected:
                        errored_tools.discard(tool_name)
                        self_corrections += 1
                    successful_calls[canonical_key] = (step_id, tool_out.artifact_id)

                    artifact_ids = [tool_out.artifact_id] if tool_out.artifact_id else []
                    await bus.emit(
                        "tool_result",
                        {
                            "step_id": step_id,
                            "tool_name": tool_name,
                            "status": "SELF-CORRECTED" if was_self_corrected else "OK",
                            "summary": tool_out.summary,
                            "observation": tool_out.observation,
                            "artifact_ids": artifact_ids,
                            "latency_ms": tool_ms,
                            "self_corrected": was_self_corrected,
                        },
                        step_id=step_id,
                    )
                    if tool_out.artifact_id and tool_out.artifact_kind and tool_out.artifact_payload is not None:
                        await bus.emit(
                            "artifact_update",
                            {
                                "artifact_id": tool_out.artifact_id,
                                "kind": tool_out.artifact_kind,
                                "payload": tool_out.artifact_payload,
                            },
                            step_id=step_id,
                        )
                        if tool_out.artifact_kind == "tle" and self.on_tle_resolved is not None:
                            self.on_tle_resolved(tool_out.artifact_payload)

                    contents.append(
                        {"role": "user", "text": f"[{step_id}] {json.dumps(tool_out.observation)}"}
                    )
                    log_records.append(
                        {
                            "run_id": run_id,
                            "step": step_id,
                            "query": prompt,
                            "model": model,
                            "kind": "tool_result",
                            "thought": parsed.thought,
                            "thought_summary": thought_summary,
                            "tool_name": tool_name,
                            "parsed_call": {"tool_name": tool_name, "tool_arguments": tool_args},
                            "tool_result": tool_out.observation,
                            "summary": tool_out.summary,
                            "prompt_sent": prompt_snapshot,
                            "raw_llm_response": raw_text,
                            "status": "SELF-CORRECTED" if was_self_corrected else "OK",
                            "self_corrected": was_self_corrected,
                            "latency_ms": {"llm": llm_ms, "tool": tool_ms},
                            "timestamp": utc_now_iso(),
                        }
                    )

        except Exception as exc:  # pragma: no cover - defensive top-level guard
            run_status = "failed"
            fail_code = "INTERNAL_ERROR"
            fail_message = str(exc)

        finally:
            # Always settle Bare LLM task within its original deadline BEFORE emitting terminal event
            if bare_task is not None:
                remaining = max(0.5, bare_deadline - time.monotonic())
                try:
                    bare_result = await asyncio.wait_for(bare_task, timeout=remaining)
                except Exception as exc:
                    bare_task.cancel()
                    await asyncio.gather(bare_task, return_exceptions=True)
                    bare_result = {
                        "status": "error",
                        "text": "",
                        "latency_ms": int(BARE_LLM_TIMEOUT_S * 1000),
                        "error": f"Bare LLM timeout ({BARE_LLM_TIMEOUT_S:g}s)" if isinstance(exc, asyncio.TimeoutError) else str(exc),
                    }
                    await bus.emit("bare_llm_result", bare_result)

            total_ms = int((time.perf_counter() - t_run_start) * 1000)
            await self.db.finish_run(run_id, run_status)

            # Auto-write redacted Grading Bundle files to logs/
            try:
                write_run_logs(
                    logs_dir=self.settings.logs_dir,
                    run_id=run_id,
                    prompt=prompt,
                    model=model,
                    started_at=started_at,
                    records=log_records,
                    bare_result=bare_result,
                    redactor=self.redactor,
                )
            except Exception:
                pass

            if run_status == "completed":
                await bus.emit(
                    "run_completed",
                    {
                        "total_steps": step_counter,
                        "total_ms": total_ms,
                        "self_corrections": self_corrections,
                    },
                )
            else:
                await bus.emit(
                    "run_failed",
                    {"code": fail_code, "message": fail_message},
                )
            await bus.close()
            self._buses.pop(run_id, None)
            if self._active_run_id == run_id:
                self._active_run_id = None
                self._active_task = None

        return RunResult(
            run_id=run_id,
            status=run_status,
            answer=final_answer_text,
            total_steps=step_counter,
            self_corrections=self_corrections,
            bare_result=bare_result,
        )
