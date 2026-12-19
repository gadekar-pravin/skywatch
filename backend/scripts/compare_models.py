"""Live head-to-head comparison of gemini-3.8-flash vs gemini-helium on all 4 presets.

Usage:
    cd backend
    uv run python scripts/compare_models.py
"""
from __future__ import annotations

import asyncio
import sys
import tempfile
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.agent.loop import AgentRunner
from app.agent.prompts import get_presets
from app.config import load_settings
from app.db import Database
from app.security import SecretRedactor
from app.tools.registry import ToolRegistry


async def main() -> int:
    base_settings = load_settings()
    if not base_settings.gemini_api_key:
        print("ERROR: GEMINI_API_KEY missing in .env")
        return 1

    models = ["gemini-3.8-flash", "gemini-helium"]
    presets = get_presets()

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        db = Database(tmp_path / "compare.db")
        await db.connect()
        logs_dir = tmp_path / "logs"

        # Redirect logs_dir to temp dir so benchmark doesn't pollute repo logs/
        orig_prop = type(base_settings).logs_dir
        type(base_settings).logs_dir = property(lambda self: logs_dir)  # type: ignore[assignment]
        try:
            redactor = SecretRedactor(api_key=base_settings.gemini_api_key)
            registry = ToolRegistry()
            async with httpx.AsyncClient(headers={"User-Agent": base_settings.user_agent}) as http:
                runner = AgentRunner(
                    db=db,
                    http=http,
                    settings=base_settings,
                    registry=registry,
                    redactor=redactor,
                )
                print(f"{'Model':<18} | {'Preset':<23} | {'Status':<9} | {'Steps':>5} | {'Fixes':>5} | {'FmtErr':>6} | {'Time':>6} | Tools")
                print("-" * 115)
                for model in models:
                    for p in presets:
                        t0 = time.perf_counter()
                        res = await runner.run_to_completion(
                            prompt=p["prompt"],
                            compare_bare_llm=False,
                            model=model,
                        )
                        dt = time.perf_counter() - t0
                        events = await db.get_run_events(res.run_id)
                        fmt_errs = sum(1 for e in events if e["type"] == "format_error")
                        tools = [
                            e["payload"]["tool_name"]
                            for e in events
                            if e["type"] == "tool_call"
                        ]
                        print(
                            f"{model:<18} | {p['preset_id']:<23} | {res.status:<9} | "
                            f"{res.total_steps:>5} | {res.self_corrections:>5} | {fmt_errs:>6} | "
                            f"{dt:>5.1f}s | {' -> '.join(tools)}"
                        )
                        if res.answer:
                            first_line = res.answer.replace("\n", " ")[:140]
                            print(f"    Answer: {first_line}")
                        else:
                            fail = [e for e in events if e["type"] == "run_failed"]
                            print(f"    Failed: {fail[-1]['payload'] if fail else 'unknown'}")
        finally:
            type(base_settings).logs_dir = orig_prop  # type: ignore[assignment]
            await db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
