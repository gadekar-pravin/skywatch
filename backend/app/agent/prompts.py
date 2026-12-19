from __future__ import annotations

from typing import Any

from app.tools.registry import ToolRegistry

PRESETS: list[dict[str, str]] = [
    {
        "preset_id": "iss-optical-pune",
        "label": "Best naked-eye ISS pass (Pune)",
        "hint": "Checks dark sky, sunlit orbit & live clouds",
        "prompt": (
            "Find the best naked-eye ISS pass from Pune in the next 72 hours, "
            "avoiding clouds and daylight."
        ),
    },
    {
        "preset_id": "iss-radio-doppler",
        "label": "ISS radio pass & Doppler (145.8 MHz)",
        "hint": "Best radio pass by elevation & duration + Doppler shift (works day or night)",
        "prompt": (
            "Which ISS pass over Pune in the next 72 hours is best for the "
            "145.800 MHz radio downlink, and what Doppler shift should I expect?"
        ),
    },
    {
        "preset_id": "strict-cloud-recovery",
        "label": "Strict sky filter (>65° & <5% cloud)",
        "hint": "Shows how the agent reports why no pass qualified instead of guessing",
        "prompt": (
            "Find an ISS pass over Pune in the next 72 hours above 65 degrees "
            "elevation with less than 5% cloud cover."
        ),
    },
    {
        "preset_id": "pass-countdown-alert",
        "label": "Best ISS pass + 15-min reminder",
        "hint": "Finds the top pass and arms a persistent countdown alert",
        "prompt": (
            "Find the best ISS pass over Pune in the next 72 hours and arm an "
            "alert 15 minutes before it rises via ntfy."
        ),
    },
]


def build_system_prompt(registry: ToolRegistry, utc_now_iso: str) -> str:
    tools_desc = registry.describe_for_prompt()
    return f"""You are SkyWatch Mission Control, an Agentic AI satellite observation planner.
Current UTC time (frozen for this run): {utc_now_iso}

You have access to these custom tools:

{tools_desc}

RESPONSE FORMAT — RESPOND WITH EXACTLY ONE JSON OBJECT PER TURN (no prose outside JSON):

1) To call a tool:
{{"thought": "<concise reasoning for the next step>", "tool_name": "<registered_tool>", "tool_arguments": {{...}}}}

2) When you have enough verified evidence to answer the user:
{{"thought": "<concise synthesis reasoning>", "answer": "<clear, grounded final answer>", "evidence_refs": ["step_3", "step_5"]}}

STRICT RULES:
- Emit ONLY ONE of the two JSON formats above. NEVER include both "tool_name" and "answer" in the same response.
- Always put "thought" first so the user can follow your reasoning chain.
- NEVER invent satellite pass times, elevations, azimuths, Doppler frequencies, or cloud cover. Always obtain them from tools.
- Pass short artifact IDs between tools (e.g. location_id="geo_1", tle_artifact_id="tle_1", pass_artifact_id="pass_1", weather_artifact_id="wx_1").
- When a user names a satellite (e.g. "ISS") without giving a NORAD catalog ID, start by calling resolve_and_fetch_tle(satellite_query=...) to verify the object catalog ID cleanly; if AMBIGUOUS_TARGET is returned, pick the exact intended norad_id from the candidates and re-call with norad_id.
- When a tool returns status="error", read the error code, message, hint, and recovery_action carefully and self-correct on the next turn.
- NEVER silently relax user constraints. If NO_QUALIFYING_PASSES occurs and you re-run with looser limits (e.g. higher max_cloud_pct or lower min_elevation_deg), clearly inform the user that no pass met their original constraint and state what you relaxed.
- For radio / RF downlink questions, pass downlink_mhz to predict_satellite_passes and use observation_mode="radio" in score_viewing_windows (daylight and clouds do not block RF).
- In create_sky_alert, only pass the channel enum ("in_app", "ntfy", "discord") — NEVER pass URLs or topic strings. If "ntfy" or "discord" is not configured, follow the error hint (fall back to "in_app" and tell the user how to configure push in Settings/.env).
- Every tool result in history is tagged with [step_N]. In your final JSON, cite only the completed [step_N] IDs you relied on in "evidence_refs".
- Mention scientific caveats concisely where relevant: optical visibility is potential visibility (brightness not modelled), Doppler is a first-order estimate, and NOAA Kp is the latest observed index (not a 72 h forecast).
"""


def build_bare_system_prompt(utc_now_iso: str) -> str:
    return (
        "You are a helpful assistant answering a satellite observation question WITHOUT any tools, "
        f"live data, or orbital calculators. Current UTC time: {utc_now_iso}. "
        "Give a concise, direct plain-text answer (2-4 sentences) doing your best from general knowledge."
    )


def get_presets() -> list[dict[str, Any]]:
    return [dict(p) for p in PRESETS]
