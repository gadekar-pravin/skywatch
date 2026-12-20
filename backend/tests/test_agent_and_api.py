from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest
import respx
from google.genai import types

from app.agent.loop import AgentRunner, GeminiBackend, LLMReply
from app.agent.parser import EnvelopeError, parse_react_envelope
from app.config import Settings
from app.db import Database
from app.export.bundle import build_readme_tool_matrix
from app.main import create_app
from app.monitor.watcher import BackgroundWatcher
from app.security import SecretRedactor
from app.tools.registry import ToolRegistry

ISS_L1 = "1 25544U 98067A   26352.80371411  .00003464  00000+0  68857-4 0  9997"
ISS_L2 = "2 25544  51.6317 106.3619 0006934 142.9268 217.2201 15.49917851600376"
T0 = datetime(2026, 12, 19, 10, 0, 0, tzinfo=UTC)


class ScriptedLLM:
    def __init__(
        self,
        json_replies: list[str | LLMReply | None],
        *,
        bare_reply: str | None = "Bare LLM guess: ISS passes around 8 PM tonight.",
        bare_delay_s: float = 0.0,
        json_delay_s: float = 0.0,
    ) -> None:
        self._replies = list(json_replies)
        self._bare_reply = bare_reply
        self._bare_delay_s = bare_delay_s
        self._json_delay_s = json_delay_s
        self.calls: int = 0
        self.recorded_contents: list[list[dict[str, str]]] = []
        self.recorded_bare: list[list[dict[str, str]]] = []

    async def generate_json(
        self, *, model: str, system_instruction: str, contents: list[dict[str, str]], timeout_s: float = 30.0
    ) -> LLMReply:
        self.recorded_contents.append([dict(c) for c in contents])
        if self._json_delay_s > 0:
            await asyncio.sleep(self._json_delay_s)
        self.calls += 1
        if not self._replies:
            return LLMReply(json.dumps({"thought": "Done", "answer": "Fallback done", "evidence_refs": []}))
        reply = self._replies.pop(0)
        return reply if isinstance(reply, LLMReply) else LLMReply(reply)

    async def generate_text(
        self, *, model: str, system_instruction: str, contents: list[dict[str, str]], timeout_s: float = 30.0
    ) -> LLMReply:
        self.recorded_bare.append([dict(c) for c in contents])
        if self._bare_delay_s > 0:
            await asyncio.sleep(self._bare_delay_s)
        return LLMReply(self._bare_reply)


# --- 1. Parser tests ---

def test_parser_strict_consumption_and_envelopes():
    t1 = parse_react_envelope(
        '```json\n{"thought": "Check Pune", "tool_name": "geocode_location", "tool_arguments": {"query": "Pune"}, "extra_note": 1}\n```'
    )
    assert t1.kind == "tool_call"
    assert t1.tool_name == "geocode_location"
    assert t1.extra_keys == ["extra_note"]

    t2 = parse_react_envelope(
        '{"thought": "All set", "answer": "Best pass is 19:42.", "evidence_refs": ["step_1"]}'
    )
    assert t2.kind == "final"
    assert t2.evidence_refs == ["step_1"]

    for bad in [
        None,
        "   ",
        '{"thought": "a", "answer": "b", "evidence_refs": []} trailing garbage',
        '{"thought": "a", "answer": "b", "evidence_refs": []}{"thought": "c", "answer": "d", "evidence_refs": []}',
        '{"thought": "both", "tool_name": "geocode_location", "tool_arguments": {}, "answer": "hi"}',
        '{"thought": "null mixed", "tool_name": "geocode_location", "tool_arguments": {}, "answer": null}',
        '{"thought": "missing args", "tool_name": "geocode_location"}',
        '{"thought": "missing refs", "answer": "done"}',
        '{"thought": "neither"}',
        '{"tool_name": "geocode_location", "tool_arguments": {}}',
    ]:
        with pytest.raises(EnvelopeError):
            parse_react_envelope(bad)


# --- 2. Agent loop tests ---

@respx.mock
async def test_loop_ambiguity_self_correction_bare_settling_and_export(tmp_path):
    respx.get("https://celestrak.org/NORAD/elements/gp.php", params={"NAME": "ISS", "FORMAT": "JSON"}).mock(
        return_value=httpx.Response(
            200,
            json=[
                {"OBJECT_NAME": "UME (ISS)", "NORAD_CAT_ID": 8709, "OBJECT_ID": "1976-019A"},
                {"OBJECT_NAME": "ISS (ZARYA)", "NORAD_CAT_ID": 25544, "OBJECT_ID": "1998-067A"},
            ],
        )
    )
    respx.get("https://celestrak.org/NORAD/elements/gp.php", params={"CATNR": "25544", "FORMAT": "TLE"}).mock(
        return_value=httpx.Response(200, text=f"ISS (ZARYA)\n{ISS_L1}\n{ISS_L2}\n")
    )

    db = Database(tmp_path / "loop.db")
    await db.connect()
    secret_hook = "https://discord.com/api/webhooks/123456/SuperSecretTokenXYZ"
    logs_dir = tmp_path / "logs"
    settings = Settings(
        GEMINI_API_KEY="AIzaSySecretKeyForRedactionTest12345",
        GEMINI_MODEL="gemini-3.8-flash",
        DISCORD_WEBHOOK_URL=secret_hook,
        NTFY_TOPIC="abcd",  # 4-char short topic must still be redacted cleanly
        SKYWATCH_DB_PATH=str(tmp_path / "loop.db"),
        SKYWATCH_LOGS_DIR=str(logs_dir),
    )
    redactor = SecretRedactor(
        api_key=settings.gemini_api_key,
        discord_webhook_url=secret_hook,
        ntfy_topic=settings.ntfy_topic,
    )

    llm = ScriptedLLM(
        [
            json.dumps({"thought": "Search ISS", "tool_name": "resolve_and_fetch_tle", "tool_arguments": {"satellite_query": "ISS"}}),
            json.dumps({"thought": "Pick NORAD 25544", "tool_name": "resolve_and_fetch_tle", "tool_arguments": {"norad_id": 25544}}),
            # Repeat successful call -> DUPLICATE_CALL
            json.dumps({"thought": "Repeat by mistake", "tool_name": "resolve_and_fetch_tle", "tool_arguments": {"norad_id": 25544}}),
            # Final answer with one valid ref, one bogus ref, and an accidental secret string to verify redaction
            json.dumps({
                "thought": "Done",
                "answer": f"Resolved ISS (25544). Secret check: {secret_hook} topic abcd",
                "evidence_refs": ["step_2", "step_999"],
            }),
        ],
        bare_delay_s=0.15,  # Delayed bare response MUST settle BEFORE run_completed!
    )

    async with httpx.AsyncClient() as http:
        runner = AgentRunner(
            db=db,
            http=http,
            settings=settings,
            registry=ToolRegistry(),
            redactor=redactor,
            llm_backend=llm,
        )
        res = await runner.run_to_completion(
            prompt=f"Resolve ISS with secret {secret_hook} and topic abcd",
            compare_bare_llm=True,
            now_utc=T0,
        )

        assert res.status == "completed"
        assert res.self_corrections == 1
        assert res.bare_result is not None and res.bare_result["status"] == "ok"

        # Verify secrets were scrubbed BEFORE reaching outbound LLM calls (both agent and bare)
        assert "SuperSecretTokenXYZ" not in llm.recorded_contents[0][0]["text"]
        assert "abcd" not in llm.recorded_contents[0][0]["text"]
        assert "SuperSecretTokenXYZ" not in llm.recorded_bare[0][0]["text"]
        assert "abcd" not in llm.recorded_bare[0][0]["text"]

        events = await db.get_run_events(res.run_id, after_seq=0)
        types_seq = [e["type"] for e in events]
        # Bare LLM result MUST arrive before single terminal event run_completed
        assert types_seq[-1] == "run_completed"
        assert types_seq.count("run_completed") == 1
        assert types_seq.index("bare_llm_result") < types_seq.index("run_completed")

        # Duplicate call produced DUPLICATE_CALL tool_error
        dup_errs = [e for e in events if e["type"] == "tool_error" and e["payload"]["code"] == "DUPLICATE_CALL"]
        assert len(dup_errs) == 1

        # Self-corrected flag set on step_2
        res_ev = [e for e in events if e["type"] == "tool_result"]
        assert len(res_ev) == 1 and res_ev[0]["payload"]["self_corrected"] is True

        # Dropped invalid evidence_ref without discarding answer; secret scrubbed
        fin = [e for e in events if e["type"] == "final_answer"][0]["payload"]
        assert fin["evidence_refs"] == ["step_2"]
        assert fin["dropped_refs"] == ["step_999"]
        assert "SuperSecretTokenXYZ" not in fin["answer"]
        assert "abcd" not in fin["answer"]

        # Auto-written redacted logs + README matrix; no duplicated SELF-CORRECTED badge
        jsonl_file = logs_dir / f"{res.run_id}.jsonl"
        md_file = logs_dir / f"{res.run_id}.md"
        assert jsonl_file.exists() and md_file.exists()
        assert "SuperSecretTokenXYZ" not in jsonl_file.read_text(encoding="utf-8")
        assert "SELF-CORRECTED · SELF-CORRECTED" not in md_file.read_text(encoding="utf-8")
        matrix = build_readme_tool_matrix(logs_dir)
        assert "resolve_and_fetch_tle" in matrix and "| 1 |" in matrix
    await db.close()


def test_gemini_thought_summary_is_split_from_envelope_text():
    envelope = '{"thought": "Need passes", "tool_name": "geocode_location", "tool_arguments": {"query": "Pune"}}'
    resp = types.GenerateContentResponse(
        candidates=[
            types.Candidate(
                content=types.Content(
                    role="model",
                    parts=[
                        types.Part(text="**Locating the observer**\nPune is not geocoded yet.", thought=True),
                        types.Part(text="**Next step**\nGeocode first.", thought=True),
                        types.Part(text=envelope),
                    ],
                )
            )
        ]
    )
    assert resp.text == envelope
    assert GeminiBackend._thought_summary(resp) == (
        "**Locating the observer**\nPune is not geocoded yet.\n\n**Next step**\nGeocode first."
    )

    no_thoughts = types.GenerateContentResponse(
        candidates=[types.Candidate(content=types.Content(role="model", parts=[types.Part(text=envelope)]))]
    )
    assert GeminiBackend._thought_summary(no_thoughts) is None


async def test_loop_streams_and_logs_redacted_thought_summaries(tmp_path):
    db = Database(tmp_path / "thoughts.db")
    await db.connect()
    logs_dir = tmp_path / "logs"
    secret_hook = "https://discord.com/api/webhooks/123456/SuperSecretTokenXYZ"
    settings = Settings(
        GEMINI_API_KEY="test",
        GEMINI_MODEL="gemini-3.8-flash",
        DISCORD_WEBHOOK_URL=secret_hook,
        SKYWATCH_LOGS_DIR=str(logs_dir),
    )
    redactor = SecretRedactor(discord_webhook_url=secret_hook)
    llm = ScriptedLLM([
        # Tool turn without a native summary (e.g. the model chose not to think)
        json.dumps({"thought": "Geocode", "tool_name": "geocode_location", "tool_arguments": {}}),
        LLMReply(
            json.dumps({"thought": "Report the error", "answer": "Could not geocode.", "evidence_refs": []}),
            thought_summary=f"**Wrapping up**\nThe geocode failed. Do not echo {secret_hook}.",
        ),
    ])
    async with httpx.AsyncClient() as http:
        runner = AgentRunner(
            db=db, http=http, settings=settings, registry=ToolRegistry(), redactor=redactor, llm_backend=llm
        )
        res = await runner.run_to_completion(prompt="Geocode nothing", now_utc=T0)
        assert res.status == "completed"
        thoughts = [e["payload"] for e in await db.get_run_events(res.run_id) if e["type"] == "thought"]
        assert len(thoughts) == 2
        assert "thought_summary" not in thoughts[0]
        assert thoughts[1]["thought_summary"].startswith("**Wrapping up**")
        assert "SuperSecretTokenXYZ" not in thoughts[1]["thought_summary"]

        jsonl = (logs_dir / f"{res.run_id}.jsonl").read_text(encoding="utf-8")
        md = (logs_dir / f"{res.run_id}.md").read_text(encoding="utf-8")
        assert "Wrapping up" in jsonl and "SuperSecretTokenXYZ" not in jsonl
        assert "> **Wrapping up**" in md and "SuperSecretTokenXYZ" not in md
    await db.close()


def test_gemini_usage_metadata_is_reported_as_token_counts():
    resp = types.GenerateContentResponse(
        candidates=[types.Candidate(content=types.Content(role="model", parts=[types.Part(text="{}")]))],
        usage_metadata=types.GenerateContentResponseUsageMetadata(
            prompt_token_count=1200, candidates_token_count=80, thoughts_token_count=300, total_token_count=1580
        ),
    )
    assert GeminiBackend._usage(resp) == {
        "prompt_tokens": 1200,
        "output_tokens": 80,
        "thought_tokens": 300,
        "total_tokens": 1580,
    }
    no_usage = types.GenerateContentResponse(candidates=resp.candidates)
    assert GeminiBackend._usage(no_usage) is None


async def test_loop_streams_each_prompt_delta_and_reply(tmp_path):
    db = Database(tmp_path / "llmio.db")
    await db.connect()
    secret_hook = "https://discord.com/api/webhooks/123456/SuperSecretTokenXYZ"
    settings = Settings(
        GEMINI_API_KEY="test",
        GEMINI_MODEL="gemini-3.8-flash",
        DISCORD_WEBHOOK_URL=secret_hook,
        SKYWATCH_LOGS_DIR=str(tmp_path / "logs"),
    )
    redactor = SecretRedactor(discord_webhook_url=secret_hook)
    tool_turn = json.dumps({"thought": "Geocode", "tool_name": "geocode_location", "tool_arguments": {}})
    llm = ScriptedLLM([
        LLMReply(tool_turn, usage={"prompt_tokens": 900, "output_tokens": 40, "total_tokens": 940}),
        LLMReply(
            json.dumps({"thought": "Stop", "answer": "Could not geocode.", "evidence_refs": []}),
            thought_summary="**Wrapping up**",
        ),
    ])
    async with httpx.AsyncClient() as http:
        runner = AgentRunner(
            db=db, http=http, settings=settings, registry=ToolRegistry(), redactor=redactor, llm_backend=llm
        )
        res = await runner.run_to_completion(
            prompt=f"Geocode nothing, then post to {secret_hook}", compare_bare_llm=True, now_utc=T0
        )
        assert res.status == "completed"
        events = await db.get_run_events(res.run_id)
        reqs = {e["payload"]["call_id"]: e["payload"] for e in events if e["type"] == "llm_request"}
        resps = {e["payload"]["call_id"]: e["payload"] for e in events if e["type"] == "llm_response"}
        assert set(reqs) == set(resps) == {"llm_1", "llm_2", "llm_bare"}
        assert "SuperSecretTokenXYZ" not in json.dumps([reqs, resps])

        # First call: the system prompt plus the user's question
        assert "system_instruction" in reqs["llm_1"]
        assert [m["role"] for m in reqs["llm_1"]["new_messages"]] == ["user"]
        # Later calls: only the messages added since the previous call
        assert "system_instruction" not in reqs["llm_2"]
        assert [m["role"] for m in reqs["llm_2"]["new_messages"]] == ["model", "user"]
        assert reqs["llm_2"]["new_messages"][0]["text"] == tool_turn
        assert reqs["llm_2"]["new_messages"][1]["text"].startswith("[step_1] ")
        assert reqs["llm_2"]["message_count"] == len(llm.recorded_contents[1]) == 3

        assert resps["llm_1"]["text"] == tool_turn
        assert resps["llm_1"]["usage"]["prompt_tokens"] == 900
        assert resps["llm_2"]["thought_summary"] == "**Wrapping up**"
        assert resps["llm_bare"]["call"] == "bare" and resps["llm_bare"]["status"] == "ok"

        # Each reply follows its request, and the reply precedes the step it produced
        order = [(e["type"], e["payload"].get("call_id")) for e in events]
        assert order.index(("llm_request", "llm_2")) < order.index(("llm_response", "llm_2"))
        first_thought = next(i for i, e in enumerate(events) if e["type"] == "thought")
        assert order.index(("llm_response", "llm_1")) < first_thought
    await db.close()


async def test_late_bare_timeout_does_not_replace_a_saved_reply(tmp_path, monkeypatch):
    """The bare reply is published, then the run's bare deadline passes while
    bare_llm_result is still being written: the fallback must not add a
    second, contradicting llm_response."""
    import app.agent.loop as loop_mod

    monkeypatch.setattr(loop_mod, "BARE_LLM_TIMEOUT_S", 0.3)
    original_emit = loop_mod.RunEventBus.emit

    async def slow_bare_result(self, event_type, payload, **kwargs):
        if event_type == "bare_llm_result" and payload.get("status") == "ok":
            await asyncio.sleep(1.0)
        return await original_emit(self, event_type, payload, **kwargs)

    monkeypatch.setattr(loop_mod.RunEventBus, "emit", slow_bare_result)
    db = Database(tmp_path / "bare_late.db")
    await db.connect()
    settings = Settings(GEMINI_API_KEY="test", GEMINI_MODEL="gemini-3.8-flash", SKYWATCH_LOGS_DIR=str(tmp_path / "logs"))
    async with httpx.AsyncClient() as http:
        runner = AgentRunner(
            db=db, http=http, settings=settings, registry=ToolRegistry(), redactor=SecretRedactor(),
            llm_backend=ScriptedLLM([], bare_reply="Bare guess"),
        )
        res = await runner.run_to_completion(prompt="Quick", compare_bare_llm=True, now_utc=T0)
        events = await db.get_run_events(res.run_id)
        bare_responses = [
            e["payload"] for e in events
            if e["type"] == "llm_response" and e["payload"]["call_id"] == "llm_bare"
        ]
        assert [r["status"] for r in bare_responses] == ["ok"]
        assert len([e for e in events if e["type"] == "bare_llm_result"]) == 1
        assert events[-1]["type"] == "run_completed"
    await db.close()


async def test_llm_call_failure_streams_an_error_response(tmp_path):
    class FailingLLM(ScriptedLLM):
        async def generate_json(self, **kwargs):
            raise RuntimeError("400 INVALID_ARGUMENT")

    db = Database(tmp_path / "llmerr.db")
    await db.connect()
    settings = Settings(GEMINI_API_KEY="test", GEMINI_MODEL="gemini-3.8-flash", SKYWATCH_LOGS_DIR=str(tmp_path / "logs"))
    async with httpx.AsyncClient() as http:
        runner = AgentRunner(
            db=db, http=http, settings=settings, registry=ToolRegistry(), redactor=SecretRedactor(),
            llm_backend=FailingLLM([]),
        )
        res = await runner.run_to_completion(prompt="Fail", now_utc=T0)
        assert res.status == "failed"
        events = await db.get_run_events(res.run_id)
        resp = next(e["payload"] for e in events if e["type"] == "llm_response")
        assert resp["status"] == "error" and "INVALID_ARGUMENT" in resp["error"]
        assert events[-1]["type"] == "run_failed"
    await db.close()


async def test_loop_format_retry_cap_and_upstream_retry_allowed(tmp_path):
    db = Database(tmp_path / "loop2.db")
    await db.connect()
    settings = Settings(
        GEMINI_API_KEY="test",
        GEMINI_MODEL="gemini-3.8-flash",
        SKYWATCH_LOGS_DIR=str(tmp_path / "logs"),
    )
    redactor = SecretRedactor()

    # 3 consecutive format errors (including None) -> fails after 2 retries (3rd attempt fails)
    llm = ScriptedLLM([None, "not json at all", '{"thought":"x","tool_name":"a","answer":"b"}'])
    async with httpx.AsyncClient() as http:
        runner = AgentRunner(
            db=db, http=http, settings=settings, registry=ToolRegistry(), redactor=redactor, llm_backend=llm
        )
        res = await runner.run_to_completion(prompt="Test format fail", now_utc=T0)
        assert res.status == "failed"
        events = await db.get_run_events(res.run_id)
        assert len([e for e in events if e["type"] == "format_error"]) == 3
        assert events[-1]["type"] == "run_failed"
        assert events[-1]["payload"]["code"] == "FORMAT_ERROR_LIMIT"

    # Final reserved iteration tool call -> run_failed MAX_ITERATIONS
    llm_max = ScriptedLLM([
        json.dumps({"thought": "still calling", "tool_name": "geocode_location", "tool_arguments": {"query": "Pune"}}),
    ])
    async with httpx.AsyncClient() as http:
        runner = AgentRunner(
            db=db, http=http, settings=settings, registry=ToolRegistry(), redactor=redactor, llm_backend=llm_max
        )
        res_max = await runner.run_to_completion(prompt="Max iter", now_utc=T0, max_iterations=1)
        assert res_max.status == "failed"
        events = await db.get_run_events(res_max.run_id)
        assert events[-1]["payload"]["code"] == "MAX_ITERATIONS"
    await db.close()


@respx.mock
async def test_loop_allows_one_retry_after_upstream_unavailable(tmp_path):
    route = respx.get("https://geocoding-api.open-meteo.com/v1/search").mock(
        side_effect=[
            httpx.Response(503, text="down"),
            httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "id": 1259229,
                            "name": "Pune",
                            "latitude": 18.52,
                            "longitude": 73.86,
                            "elevation": 554.0,
                            "country_code": "IN",
                            "timezone": "Asia/Kolkata",
                            "population": 3124458,
                        }
                    ]
                },
            ),
        ]
    )
    db = Database(tmp_path / "loop3.db")
    await db.connect()
    settings = Settings(
        GEMINI_API_KEY="test",
        GEMINI_MODEL="gemini-3.8-flash",
        SKYWATCH_LOGS_DIR=str(tmp_path / "logs"),
    )
    llm = ScriptedLLM([
        json.dumps({"thought": "Try 1", "tool_name": "geocode_location", "tool_arguments": {"query": "Pune"}}),
        json.dumps({"thought": "Retry once", "tool_name": "geocode_location", "tool_arguments": {"query": "Pune"}}),
        json.dumps({"thought": "Done", "answer": "Pune resolved.", "evidence_refs": ["step_2"]}),
    ])
    async with httpx.AsyncClient() as http:
        runner = AgentRunner(
            db=db, http=http, settings=settings, registry=ToolRegistry(), redactor=SecretRedactor(), llm_backend=llm
        )
        res = await runner.run_to_completion(prompt="Find Pune", now_utc=T0)
        assert res.status == "completed"
        assert res.self_corrections == 1
        assert route.call_count == 2
    await db.close()


# --- 3. SSE Reconnect & API tests ---

@respx.mock
async def test_api_sse_reconnect_dedupe_and_settings(tmp_path):
    settings = Settings(
        GEMINI_API_KEY="AIzaSyFakeSecret123456789012345",
        GEMINI_MODEL="gemini-3.8-flash",
        DISCORD_WEBHOOK_URL="https://discord.com/api/webhooks/111/SecretToken999",
        NTFY_TOPIC="env-default-topic",
        SKYWATCH_DB_PATH=str(tmp_path / "api.db"),
        SKYWATCH_LOGS_DIR=str(tmp_path / "logs"),
    )
    llm = ScriptedLLM(
        [
            json.dumps({"thought": "Run 1", "answer": "Hello from SkyWatch.", "evidence_refs": []}),
            json.dumps({"thought": "Run 2", "answer": "Second run.", "evidence_refs": []}),
        ],
        json_delay_s=0.05,
    )
    app = create_app(settings=settings, llm_backend=llm, start_watcher=False)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            h = await client.get("/api/health")
            assert h.status_code == 200 and h.json()["model"] == "gemini-3.8-flash"

            # Notification settings: Discord URL never returned; clearing ntfy_topic disables .env fallback!
            ns = await client.get("/api/settings/notifications")
            assert ns.status_code == 200
            assert ns.json()["discord_configured"] is True
            assert ns.json()["ntfy_topic"] == "env-default-topic"
            assert "SecretToken999" not in ns.text

            clear_ntfy = await client.put("/api/settings/notifications", json={"ntfy_topic": ""})
            assert clear_ntfy.status_code == 200 and clear_ntfy.json()["ntfy_configured"] is False
            ns_after = await client.get("/api/settings/notifications")
            assert ns_after.json()["ntfy_configured"] is False and ns_after.json()["ntfy_topic"] == ""
            push_disabled = await client.post("/api/alerts/test-push", json={"channel": "ntfy"})
            assert push_disabled.status_code == 400

            bad_ntfy = await client.put(
                "/api/settings/notifications", json={"ntfy_topic": "https://evil.com/pwn"}
            )
            assert bad_ntfy.status_code == 400
            good_ntfy = await client.put(
                "/api/settings/notifications", json={"ntfy_topic": "skywatch-demo-01"}
            )
            assert good_ntfy.status_code == 200 and good_ntfy.json()["ntfy_configured"] is True

            # Start run + test 409 single-active-run guard
            r1 = await client.post("/api/runs", json={"prompt": "Hi", "compare_bare_llm": False})
            assert r1.status_code == 200
            run_id = r1.json()["run_id"]
            r2 = await client.post("/api/runs", json={"prompt": "Concurrent", "compare_bare_llm": False})
            assert r2.status_code == 409

            # Stream full SSE
            sse_resp = await client.get(f"/api/runs/{run_id}/stream")
            assert sse_resp.status_code == 200
            ids = [
                int(ln.split(":", 1)[1].strip())
                for ln in sse_resp.text.splitlines()
                if ln.startswith("id:")
            ]
            assert ids == list(range(1, len(ids) + 1))

            # Second run: fire two concurrent POSTs after a completed run with paused create_run
            orig_create = app.state.db.create_run

            async def slow_create(*args, **kwargs):
                await asyncio.sleep(0.05)
                return await orig_create(*args, **kwargs)

            app.state.db.create_run = slow_create  # type: ignore[method-assign]
            try:
                c1, c2 = await asyncio.gather(
                    client.post("/api/runs", json={"prompt": "Race A", "compare_bare_llm": False}),
                    client.post("/api/runs", json={"prompt": "Race B", "compare_bare_llm": False}),
                )
            finally:
                app.state.db.create_run = orig_create  # type: ignore[method-assign]
            assert sorted([c1.status_code, c2.status_code]) == [200, 409]
            winner_id = c1.json()["run_id"] if c1.status_code == 200 else c2.json()["run_id"]
            await client.get(f"/api/runs/{winner_id}/stream")

            # Reconnect with Last-Event-ID=2 -> receives strictly seq > 2, no duplicates
            sse_resume = await client.get(
                f"/api/runs/{run_id}/stream", headers={"Last-Event-ID": "2"}
            )
            resumed_ids = [
                int(ln.split(":", 1)[1].strip())
                for ln in sse_resume.text.splitlines()
                if ln.startswith("id:")
            ]
            assert resumed_ids == list(range(3, len(ids) + 1))

            # Replay & export endpoints work
            rep = await client.get(f"/api/runs/{run_id}/replay")
            assert rep.status_code == 200 and len(rep.json()["events"]) == len(ids)
            exp = await client.get(f"/api/runs/{run_id}/export", params={"format": "md"})
            assert exp.status_code == 200 and "Hello from SkyWatch." in exp.text


# --- 4. Watcher & Dedupe tests ---

async def test_watcher_position_carries_tle_epoch():
    settings = Settings(GEMINI_API_KEY="test")
    async with httpx.AsyncClient() as http:
        watcher = BackgroundWatcher(
            db=None, http=http, settings=settings, redactor=SecretRedactor()
        )
        default_tle = watcher._tracked_tle
        assert default_tle is not None, "fallback ISS TLE should load"

        pos = watcher._tracked_position()
        assert pos is not None
        assert pos["norad_id"] == 25544
        assert pos["tle_epoch_utc"] == default_tle["epoch_utc"]

        # A TLE without an epoch sends null rather than inventing one.
        watcher.set_tracked_satellite(
            {k: default_tle[k] for k in ("name", "norad_id", "line1", "line2")}
        )
        pos = watcher._tracked_position()
        assert pos is not None
        assert pos["tle_epoch_utc"] is None


@respx.mock
async def test_watcher_recurring_episodes_restart_and_sim_isolation(tmp_path):
    db_path = tmp_path / "watcher.db"
    db = Database(db_path)
    await db.connect()
    settings = Settings(GEMINI_API_KEY="test", NTFY_TOPIC="skywatch-test-topic")
    redactor = SecretRedactor(ntfy_topic="skywatch-test-topic")

    ntfy_route = respx.post("https://ntfy.sh/skywatch-test-topic").mock(
        return_value=httpx.Response(200, text="ok")
    )

    # Seed a kp_threshold rule and a pass_countdown rule
    await db.insert_alert_rule(
        alert_id="alert_kp",
        rule_type="kp_threshold",
        channel="ntfy",
        config={"kp_threshold": 5.0},
    )
    aos_dt = T0 + timedelta(minutes=20)
    fire_dt = T0 + timedelta(minutes=5)
    await db.insert_alert_rule(
        alert_id="alert_cd",
        rule_type="pass_countdown",
        channel="in_app",
        config={
            "pass_id": "P1",
            "satellite_name": "ISS (ZARYA)",
            "location_name": "Pune",
            "aos_utc": aos_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "aos_local": "15:50 IST",
            "max_elevation_deg": 55.0,
            "lead_minutes": 15,
            "fires_at_utc": fire_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "fires_at_local": "15:35 IST",
        },
        expires_at=aos_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
    )

    async with httpx.AsyncClient() as http:
        w1 = BackgroundWatcher(db=db, http=http, settings=settings, redactor=redactor)

        # Simulated alert uses sim: key and does NOT push externally or consume real keys
        sim = await w1.simulate_alert(alert_id="alert_kp")
        assert sim["simulated"] is True and sim["dedupe_key"].startswith("sim:alert_kp:")
        assert ntfy_route.call_count == 0

        # Episode 1: Kp 5.33 at 06:00 -> fires once via ntfy
        t1 = await w1.evaluate_rules_once(
            now_utc=T0,
            kp_override={"latest": 5.33, "time_tag": "2026-12-19T06:00:00", "label": "G1 Minor Storm"},
        )
        assert len(t1) == 1 and t1[0]["alert_id"] == "alert_kp" and t1[0]["status"] == "sent"
        assert ntfy_route.call_count == 1

        # Simulate watcher restart during same Kp episode -> MUST NOT double-send
        w2 = BackgroundWatcher(db=db, http=http, settings=settings, redactor=redactor)
        t_dup = await w2.evaluate_rules_once(
            now_utc=T0 + timedelta(minutes=1),
            kp_override={"latest": 5.33, "time_tag": "2026-12-19T06:00:00", "label": "G1 Minor Storm"},
        )
        assert t_dup == []
        assert ntfy_route.call_count == 1

        # Episode 2: fresh 3-hour Kp sample (09:00) + countdown reaches T-15m (T0 + 6m)
        t2 = await w2.evaluate_rules_once(
            now_utc=T0 + timedelta(minutes=6),
            kp_override={"latest": 6.0, "time_tag": "2026-12-19T09:00:00", "label": "G2 Moderate Storm"},
        )
        fired_ids = {x["alert_id"] for x in t2}
        assert fired_ids == {"alert_kp", "alert_cd"}
        assert ntfy_route.call_count == 2

        # Countdown rule is now deactivated; re-evaluating before AOS does not resend
        t3 = await w2.evaluate_rules_once(
            now_utc=T0 + timedelta(minutes=10),
            kp_override={"latest": 2.0, "time_tag": "2026-12-19T12:00:00", "label": "Quiet"},
        )
        assert t3 == []
    await db.close()


async def test_watcher_live_proximity_two_episodes_restart_expiry_and_isolation(tmp_path):
    from app.orbital.engine import predict_passes

    # Precompute two actual ISS passes over Pune from T0
    pred = predict_passes(
        name="ISS (ZARYA)",
        line1=ISS_L1,
        line2=ISS_L2,
        lat=18.51957,
        lon=73.85535,
        elevation_m=554.0,
        timezone_name="Asia/Kolkata",
        start_utc=T0,
        hours_ahead=48,
        min_elevation_deg=15.0,
    )
    assert len(pred["passes"]) >= 2
    rise1 = datetime.fromisoformat(pred["passes"][0]["aos_utc"].replace("Z", "+00:00"))
    rise2 = datetime.fromisoformat(pred["passes"][1]["aos_utc"].replace("Z", "+00:00"))
    expiry = rise2 + timedelta(hours=2)

    db = Database(tmp_path / "prox.db")
    await db.connect()
    settings = Settings(GEMINI_API_KEY="test", SKYWATCH_LOGS_DIR=str(tmp_path / "logs"))
    redactor = SecretRedactor()

    # Insert one broken rule BEFORE the proximity rule to verify per-rule error isolation
    await db.insert_alert_rule(
        alert_id="alert_broken",
        rule_type="pass_countdown",
        channel="in_app",
        config={"malformed": True},
    )
    await db.insert_alert_rule(
        alert_id="alert_prox",
        rule_type="live_proximity",
        channel="in_app",
        config={
            "satellite_name": "ISS (ZARYA)",
            "norad_id": 25544,
            "line1": ISS_L1,
            "line2": ISS_L2,
            "location_name": "Pune",
            "latitude": 18.51957,
            "longitude": 73.85535,
            "elevation_m": 554.0,
            "timezone": "Asia/Kolkata",
            "min_elevation_deg": 15.0,
        },
        expires_at=expiry.strftime("%Y-%m-%dT%H:%M:%SZ"),
    )

    async with httpx.AsyncClient() as http:
        w1 = BackgroundWatcher(db=db, http=http, settings=settings, redactor=redactor)

        # 30 seconds before rise1 -> does not fire
        assert await w1.evaluate_rules_once(now_utc=rise1 - timedelta(seconds=30)) == []

        # 2 seconds after rise1 -> fires once
        f1 = await w1.evaluate_rules_once(now_utc=rise1 + timedelta(seconds=2))
        assert len(f1) == 1 and f1[0]["alert_id"] == "alert_prox"

        # Recreate watcher (restart) 60s into same delivery window -> MUST NOT re-fire
        w2 = BackgroundWatcher(db=db, http=http, settings=settings, redactor=redactor)
        assert await w2.evaluate_rules_once(now_utc=rise1 + timedelta(seconds=60)) == []

        # Second qualifying pass rise2 -> fires second distinct delivery key
        f2 = await w2.evaluate_rules_once(now_utc=rise2 + timedelta(seconds=5))
        assert len(f2) == 1 and f2[0]["dedupe_key"] != f1[0]["dedupe_key"]

        # After expiry -> rule deactivated, zero deliveries
        assert await w2.evaluate_rules_once(now_utc=expiry + timedelta(minutes=1)) == []
        active = await db.list_alert_rules(active_only=True)
        assert all(r["alert_id"] != "alert_prox" for r in active)
    await db.close()
