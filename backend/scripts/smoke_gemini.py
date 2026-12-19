"""Phase 1 smoke test for GEMINI_MODEL (default: gemini-3.8-flash) in JSON mode.

Usage:
    cd backend
    uv run python scripts/smoke_gemini.py
"""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from google import genai
from google.genai import types

from app.config import load_settings


SYSTEM_PROMPT = """You are SkyWatch Mission Control. Respond ONLY with a single JSON object.
Valid shapes:
1) Tool call: {"thought": "...", "tool_name": "predict_satellite_passes", "tool_arguments": {"location_id": "geo_1", "tle_artifact_id": "tle_1", "hours_ahead": 72, "min_elevation_deg": 15, "downlink_mhz": 145.8}}
2) Final answer: {"thought": "...", "answer": "...", "evidence_refs": ["step_1"]}
"""


async def main() -> int:
    settings = load_settings()
    if not settings.gemini_api_key or settings.gemini_api_key.startswith("your-"):
        print("ERROR: GEMINI_API_KEY is not set in skywatch/.env")
        return 1

    print(f"Testing model: {settings.gemini_model} (response_mime_type='application/json', no schema)")
    client = genai.Client(api_key=settings.gemini_api_key)
    cfg = types.GenerateContentConfig(
        system_instruction=SYSTEM_PROMPT,
        response_mime_type="application/json",
        temperature=0.1,
    )

    # Check 1: Tool call with nested tool_arguments
    r1 = await client.aio.models.generate_content(
        model=settings.gemini_model,
        contents=[
            types.Content(
                role="user",
                parts=[
                    types.Part.from_text(
                        text=(
                            "We already resolved Pune as geo_1 and ISS as tle_1. "
                            "Call predict_satellite_passes for 48 hours at 20 deg min elevation "
                            "with 145.8 MHz downlink."
                        )
                    )
                ],
            )
        ],
        config=cfg,
    )
    print("\n--- Check 1 (Tool Call) ---")
    print("Raw:", r1.text)
    d1 = json.loads(r1.text or "")
    assert "thought" in d1 and d1.get("tool_name") == "predict_satellite_passes", f"Unexpected: {d1}"
    args1 = d1.get("tool_arguments")
    assert isinstance(args1, dict), f"Missing nested args: {d1}"
    assert args1.get("location_id") == "geo_1", f"Bad location_id: {args1}"
    assert args1.get("tle_artifact_id") == "tle_1", f"Bad tle_artifact_id: {args1}"
    assert int(args1.get("hours_ahead", 0)) == 48, f"Bad hours_ahead: {args1}"
    assert float(args1.get("min_elevation_deg", 0)) == 20.0, f"Bad min_elevation_deg: {args1}"
    assert float(args1.get("downlink_mhz", 0)) == 145.8, f"Bad downlink_mhz: {args1}"
    assert "answer" not in d1, f"Mixed envelope: {d1}"
    print("Check 1 PASSED")

    # Check 2: Final answer
    r2 = await client.aio.models.generate_content(
        model=settings.gemini_model,
        contents=[
            types.Content(
                role="user",
                parts=[types.Part.from_text(text="Summarize the result from [step_1]: best ISS pass is 19:42 IST at 58.4 deg.")],
            )
        ],
        config=cfg,
    )
    print("\n--- Check 2 (Final Answer) ---")
    print("Raw:", r2.text)
    d2 = json.loads(r2.text or "")
    assert "thought" in d2 and isinstance(d2.get("answer"), str), f"Unexpected: {d2}"
    assert "tool_name" not in d2, f"Mixed envelope: {d2}"
    print("Check 2 PASSED")
    print(f"\nALL SMOKE CHECKS PASSED FOR {settings.gemini_model}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
