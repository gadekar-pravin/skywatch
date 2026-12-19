from __future__ import annotations

import asyncio
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.orbital.engine import predict_passes
from app.tools.common import RunContext, ToolOutput, make_error


class PredictPassesArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    location_id: str = Field(..., min_length=1, description="Location artifact ID (e.g. 'geo_1').")
    tle_artifact_id: str = Field(..., min_length=1, description="TLE artifact ID (e.g. 'tle_1').")
    hours_ahead: int = Field(
        default=72, ge=1, le=168, description="Forecast window length in hours (1-168)."
    )
    min_elevation_deg: float = Field(
        default=15.0, ge=5.0, le=80.0, description="Minimum elevation threshold in degrees (5-80)."
    )
    downlink_mhz: float | None = Field(
        default=None,
        ge=10.0,
        le=30000.0,
        description="Optional RF downlink frequency in MHz (10-30000) to compute Doppler shift.",
    )


async def predict_satellite_passes(args: PredictPassesArgs, ctx: RunContext) -> ToolOutput:
    loc = ctx.get_artifact(args.location_id, expected_kind="location")
    if loc is None:
        return make_error(
            "ARTIFACT_NOT_FOUND",
            f"Unknown location_id '{args.location_id}'.",
            "Call geocode_location first or use a valid location artifact ID from this run.",
            recovery_action={"tool": "geocode_location", "details": "Resolve observer location."},
            extra={"valid_location_ids": ctx.list_artifact_ids("location")},
        )

    tle = ctx.get_artifact(args.tle_artifact_id, expected_kind="tle")
    if tle is None:
        return make_error(
            "ARTIFACT_NOT_FOUND",
            f"Unknown tle_artifact_id '{args.tle_artifact_id}'.",
            "Call resolve_and_fetch_tle first or use a valid TLE artifact ID from this run.",
            recovery_action={"tool": "resolve_and_fetch_tle", "details": "Fetch satellite TLE."},
            extra={"valid_tle_ids": ctx.list_artifact_ids("tle")},
        )

    result = await asyncio.to_thread(
        predict_passes,
        name=tle["name"],
        line1=tle["line1"],
        line2=tle["line2"],
        lat=loc["latitude"],
        lon=loc["longitude"],
        elevation_m=loc["elevation_m"],
        timezone_name=loc["timezone"],
        start_utc=ctx.now_utc,
        hours_ahead=args.hours_ahead,
        min_elevation_deg=args.min_elevation_deg,
        downlink_mhz=args.downlink_mhz,
    )

    passes = result["passes"]
    if not passes:
        return make_error(
            "NO_QUALIFYING_PASSES",
            (
                f"No passes of {tle['name']} above {args.min_elevation_deg}° elevation over "
                f"{loc['name']} in the next {args.hours_ahead} hours."
            ),
            (
                "Lower min_elevation_deg (down to 5°), extend hours_ahead (up to 168 h), "
                "or verify that the satellite's inclination can reach this observer latitude."
            ),
            recovery_action={
                "tool": "predict_satellite_passes",
                "details": "Retry with lower min_elevation_deg or larger hours_ahead if appropriate.",
            },
            extra={
                "location_id": args.location_id,
                "tle_artifact_id": args.tle_artifact_id,
                "observer_latitude": loc["latitude"],
            },
        )

    artifact_payload: dict[str, Any] = {
        "location_id": args.location_id,
        "tle_artifact_id": args.tle_artifact_id,
        "location": {
            "name": loc["name"],
            "country_code": loc["country_code"],
            "latitude": loc["latitude"],
            "longitude": loc["longitude"],
            "elevation_m": loc["elevation_m"],
            "timezone": loc["timezone"],
        },
        "satellite": {
            "name": tle["name"],
            "norad_id": tle["norad_id"],
            "epoch_utc": tle["epoch_utc"],
            "source": tle["source"],
        },
        "downlink_mhz": args.downlink_mhz,
        **result,
    }
    pass_artifact_id = await ctx.save_artifact("pass", "passes", artifact_payload)

    top_summaries = []
    for p in passes[:5]:
        entry: dict[str, Any] = {
            "pass_id": p["pass_id"],
            "culmination_local": p["culmination_local"],
            "max_elevation_deg": p["max_elevation_deg"],
            "duration": p["duration_text"],
            "observer_sun_alt_deg": p["observer_sun_alt_deg"],
            "sunlit_fraction": p["sunlit_fraction"],
            "clipped": p["clipped_start"] or p["clipped_end"],
        }
        if "doppler" in p:
            entry["doppler_khz"] = {
                "aos": round(p["doppler"]["aos_hz"] / 1000.0, 2),
                "closest_approach": round(p["doppler"]["closest_approach_hz"] / 1000.0, 3),
                "los": round(p["doppler"]["los_hz"] / 1000.0, 2),
            }
        top_summaries.append(entry)

    obs = {
        "status": "ok",
        "pass_artifact_id": pass_artifact_id,
        "passes_found": len(passes),
        "window_utc": [result["window_start_utc"], result["window_end_utc"]],
        "always_visible": result["always_visible"],
        "top": top_summaries,
        "note": (
            f"AOS and LOS represent {args.min_elevation_deg}° elevation crossings, not 0° horizon. "
            "Culmination is maximum elevation; Doppler crosses 0 Hz at closest approach (minimum range)."
        ),
    }
    summary = (
        f"{len(passes)} pass{'es' if len(passes) != 1 else ''} ≥ {args.min_elevation_deg:g}° "
        f"over {loc['name']} ({args.hours_ahead} h) · id {pass_artifact_id}"
        + (f" · Doppler @{args.downlink_mhz:g} MHz" if args.downlink_mhz else "")
    )
    return ToolOutput(
        observation=obs,
        summary=summary,
        artifact_id=pass_artifact_id,
        artifact_kind="passes",
        artifact_payload={"pass_artifact_id": pass_artifact_id, **artifact_payload},
    )
