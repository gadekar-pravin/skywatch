from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field

from app.tools.common import RunContext, ToolOutput, make_error

# Optical scoring weights (documented in README)
OPTICAL_WEIGHT_ELEVATION = 0.40
OPTICAL_WEIGHT_CLEAR_SKY = 0.30
OPTICAL_WEIGHT_SUNLIT = 0.20
OPTICAL_WEIGHT_DARKNESS = 0.10
EVENING_BONUS_POINTS = 5.0


class ScoreWindowsArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pass_artifact_id: str = Field(..., min_length=1, description="Pass artifact ID (e.g. 'pass_1').")
    weather_artifact_id: str | None = Field(
        default=None,
        description="Weather artifact ID (e.g. 'wx_1'). Required in optical mode; optional in radio mode.",
    )
    observation_mode: Literal["optical", "radio"] = Field(
        default="optical",
        description="'optical' for naked-eye viewing (requires dark sky, sunlit satellite, low cloud); 'radio' for RF downlinks.",
    )
    max_cloud_pct: float = Field(
        default=35.0,
        ge=0.0,
        le=100.0,
        description="Maximum allowed cloud cover percentage in optical mode (0-100).",
    )
    prefer_evening: bool = Field(
        default=False,
        description="Apply a small ranking bonus for local evening passes (18:00-23:00).",
    )


def _is_evening_local(utc_iso: str, tz_name: str) -> bool:
    dt = datetime.fromisoformat(utc_iso.replace("Z", "+00:00"))
    try:
        tz = ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        tz = None
    local_dt = dt.astimezone(tz) if tz else dt
    return 18 <= local_dt.hour < 23


async def score_viewing_windows(args: ScoreWindowsArgs, ctx: RunContext) -> ToolOutput:
    pass_art = ctx.get_artifact(args.pass_artifact_id, expected_kind="passes")
    if pass_art is None:
        return make_error(
            "ARTIFACT_NOT_FOUND",
            f"Unknown pass_artifact_id '{args.pass_artifact_id}'.",
            "Call predict_satellite_passes first or supply a valid pass artifact ID.",
            extra={"valid_pass_ids": ctx.list_artifact_ids("passes")},
        )

    passes: list[dict[str, Any]] = pass_art["passes"]
    tz_name = str(pass_art["location"].get("timezone", "UTC"))

    if args.observation_mode == "radio":
        ranked_radio: list[dict[str, Any]] = []
        for p in passes:
            el_score = min(1.0, float(p["max_elevation_deg"]) / 80.0) * 65.0
            dur_score = min(1.0, float(p["duration_seconds"]) / 600.0) * 35.0
            score = round(min(100.0, el_score + dur_score), 1)
            clipped = bool(p["clipped_start"] or p["clipped_end"])
            row: dict[str, Any] = {
                "pass_id": p["pass_id"],
                "score": score,
                "max_elevation_deg": p["max_elevation_deg"],
                "duration": p["duration_text"],
                "aos_local": p["aos_local"],
                "culmination_local": p["culmination_local"],
                "los_local": p["los_local"],
                "clipped": clipped,
                "reason": f"{p['max_elevation_deg']}° max, {p['duration_text']}"
                + (" (clipped)" if clipped else ""),
            }
            if "doppler" in p:
                row["doppler_khz"] = {
                    "aos": round(p["doppler"]["aos_hz"] / 1000.0, 2),
                    "closest_approach": round(p["doppler"]["closest_approach_hz"] / 1000.0, 3),
                    "los": round(p["doppler"]["los_hz"] / 1000.0, 2),
                }
            ranked_radio.append(row)
        ranked_radio.sort(key=lambda r: r["score"], reverse=True)
        payload = {
            "pass_artifact_id": args.pass_artifact_id,
            "weather_artifact_id": args.weather_artifact_id,
            "mode": "radio",
            "constraints": {"observation_mode": "radio"},
            "analysed": len(passes),
            "qualifying": len(ranked_radio),
            "rejected": {},
            "ranked": ranked_radio,
            "pass_statuses": {
                r["pass_id"]: {
                    "rank": idx + 1,
                    "score": r["score"],
                    "qualified": True,
                    "reason": r["reason"],
                }
                for idx, r in enumerate(ranked_radio)
            },
            "caveat": "Radio mode ignores daylight and cloud cover; Doppler is a first-order estimate.",
        }
        score_id = await ctx.save_artifact("score", "score", payload)
        obs = {
            "status": "ok",
            "score_artifact_id": score_id,
            "mode": "radio",
            "analysed": len(passes),
            "qualifying": len(ranked_radio),
            "rejected": {},
            "ranked": ranked_radio[:5],
            "caveat": payload["caveat"],
        }
        best = ranked_radio[0]
        summary = (
            f"Radio mode · {len(passes)} analysed · best {best['pass_id']} "
            f"(score {best['score']}/100, {best['max_elevation_deg']}°)"
        )
        return ToolOutput(
            observation=obs,
            summary=summary,
            artifact_id=score_id,
            artifact_kind="score",
            artifact_payload={"score_artifact_id": score_id, **payload},
        )

    # Optical mode requires matching weather_artifact_id
    if not args.weather_artifact_id:
        return make_error(
            "VALIDATION_ERROR",
            "observation_mode='optical' requires weather_artifact_id.",
            "Call get_sky_weather_and_space_weather(pass_artifact_id=...) first, or use observation_mode='radio'.",
            recovery_action={
                "tool": "get_sky_weather_and_space_weather",
                "details": f"Fetch weather for {args.pass_artifact_id}.",
            },
            extra={"valid_weather_ids": ctx.list_artifact_ids("weather")},
        )

    wx_art = ctx.get_artifact(args.weather_artifact_id, expected_kind="weather")
    if wx_art is None:
        return make_error(
            "ARTIFACT_NOT_FOUND",
            f"Unknown weather_artifact_id '{args.weather_artifact_id}'.",
            "Use a valid weather artifact ID from this run.",
            extra={"valid_weather_ids": ctx.list_artifact_ids("weather")},
        )

    if wx_art.get("pass_artifact_id") != args.pass_artifact_id:
        return make_error(
            "VALIDATION_ERROR",
            (
                f"weather_artifact_id '{args.weather_artifact_id}' belongs to "
                f"'{wx_art.get('pass_artifact_id')}', not '{args.pass_artifact_id}'."
            ),
            f"Call get_sky_weather_and_space_weather(pass_artifact_id='{args.pass_artifact_id}') first.",
            recovery_action={
                "tool": "get_sky_weather_and_space_weather",
                "details": f"Fetch weather matching {args.pass_artifact_id}.",
            },
        )

    wx_by_pass = {x["pass_id"]: x for x in wx_art["per_pass"]}
    rejected_counts = {
        "daylight": 0,
        "eclipsed": 0,
        "cloud_above_limit": 0,
        "cloud_unknown": 0,
    }
    ranked_opt: list[dict[str, Any]] = []
    nearest_cloud_candidates: list[dict[str, Any]] = []
    pass_statuses: dict[str, dict[str, Any]] = {}

    for p in passes:
        pid = p["pass_id"]
        sun_alt = float(p["observer_sun_alt_deg"])
        sunlit_frac = float(p["sunlit_fraction"])
        wx_row = wx_by_pass.get(pid, {})
        cloud_pct = wx_row.get("cloud_cover_pct")
        clipped = bool(p["clipped_start"] or p["clipped_end"])

        if sun_alt > -6.0:
            rejected_counts["daylight"] += 1
            pass_statuses[pid] = {
                "qualified": False,
                "reason": f"Daylight (sun {sun_alt:+.1f}° > -6°)",
            }
            continue
        if sunlit_frac <= 0.0:
            rejected_counts["eclipsed"] += 1
            pass_statuses[pid] = {
                "qualified": False,
                "reason": "Satellite fully eclipsed in Earth's shadow",
            }
            continue
        if cloud_pct is None:
            rejected_counts["cloud_unknown"] += 1
            pass_statuses[pid] = {
                "qualified": False,
                "reason": "Cloud cover unknown for pass hour",
            }
            continue
        if float(cloud_pct) > args.max_cloud_pct:
            rejected_counts["cloud_above_limit"] += 1
            nearest_cloud_candidates.append(
                {
                    "pass_id": pid,
                    "culmination_local": p["culmination_local"],
                    "max_elevation_deg": p["max_elevation_deg"],
                    "cloud_cover_pct": float(cloud_pct),
                }
            )
            pass_statuses[pid] = {
                "qualified": False,
                "reason": f"Cloud {cloud_pct:.0f}% > limit {args.max_cloud_pct:g}%",
            }
            continue

        el_norm = min(1.0, float(p["max_elevation_deg"]) / 80.0)
        clear_norm = max(0.0, 1.0 - float(cloud_pct) / 100.0)
        dark_norm = min(1.0, max(0.0, (-sun_alt - 6.0) / 12.0))
        base = 100.0 * (
            OPTICAL_WEIGHT_ELEVATION * el_norm
            + OPTICAL_WEIGHT_CLEAR_SKY * clear_norm
            + OPTICAL_WEIGHT_SUNLIT * sunlit_frac
            + OPTICAL_WEIGHT_DARKNESS * dark_norm
        )
        evening = args.prefer_evening and _is_evening_local(p["culmination_utc"], tz_name)
        score = round(min(100.0, base + (EVENING_BONUS_POINTS if evening else 0.0)), 1)
        reason = (
            f"dark sky (sun {sun_alt:.1f}°), {cloud_pct:.0f}% cloud, "
            f"{p['max_elevation_deg']}° max"
            + (" (clipped)" if clipped else "")
        )
        ranked_opt.append(
            {
                "pass_id": pid,
                "score": score,
                "aos_local": p["aos_local"],
                "culmination_local": p["culmination_local"],
                "los_local": p["los_local"],
                "aos_azimuth_deg": p["aos_azimuth_deg"],
                "culmination_azimuth_deg": p["culmination_azimuth_deg"],
                "los_azimuth_deg": p["los_azimuth_deg"],
                "duration": p["duration_text"],
                "max_elevation_deg": p["max_elevation_deg"],
                "cloud_cover_pct": float(cloud_pct),
                "sunlit_fraction": sunlit_frac,
                "shadow_transitions": p["shadow_transitions"],
                "clipped": clipped,
                "reason": reason,
            }
        )

    if not ranked_opt:
        nearest_cloud_candidates.sort(key=lambda x: x["cloud_cover_pct"])
        if nearest_cloud_candidates:
            min_cloud = nearest_cloud_candidates[0]["cloud_cover_pct"]
            suggested_limit = min(100.0, round(min_cloud + 10.0, 0))
            hint = (
                f"Nearest dark sunlit pass has {min_cloud:.0f}% cloud cover. "
                f"You may re-call score_viewing_windows with max_cloud_pct={suggested_limit:g} "
                "and clearly tell the user you relaxed their cloud limit."
            )
            recovery = {
                "tool": "score_viewing_windows",
                "details": f"Retry with max_cloud_pct={suggested_limit:g} and disclose the change.",
            }
        elif rejected_counts["cloud_unknown"] > 0:
            hint = (
                f"{rejected_counts['cloud_unknown']} dark sunlit pass(es) lacked cloud-cover forecast data "
                "(outside Open-Meteo coverage or null values). Re-fetch weather, shorten hours_ahead, "
                "or switch to observation_mode='radio'."
            )
            recovery = {
                "tool": "get_sky_weather_and_space_weather",
                "details": "Retry weather fetch or shorten forecast horizon.",
            }
        else:
            hint = (
                "No passes were both dark (sun <= -6°) and sunlit. Extend hours_ahead (up to 168 h), "
                "lower min_elevation_deg, or switch to observation_mode='radio'."
            )
            recovery = {
                "tool": "predict_satellite_passes",
                "details": "Extend hours_ahead or lower min_elevation_deg.",
            }
        return make_error(
            "NO_QUALIFYING_PASSES",
            (
                f"0 of {len(passes)} passes qualify in optical mode "
                f"(max_cloud_pct <= {args.max_cloud_pct:g}%, observer sun <= -6°, sunlit > 0)."
            ),
            hint,
            recovery_action=recovery,
            extra={
                "analysed": len(passes),
                "rejected": rejected_counts,
                "nearest_candidates": nearest_cloud_candidates[:3],
            },
        )

    ranked_opt.sort(key=lambda r: r["score"], reverse=True)
    for idx, r in enumerate(ranked_opt):
        pass_statuses[r["pass_id"]] = {
            "rank": idx + 1,
            "score": r["score"],
            "qualified": True,
            "reason": r["reason"],
        }

    caveat = (
        "Potential optical visibility only (dark sky, sunlit satellite, low cloud); "
        "apparent brightness/magnitude is not modelled."
    )
    payload = {
        "pass_artifact_id": args.pass_artifact_id,
        "weather_artifact_id": args.weather_artifact_id,
        "mode": "optical",
        "constraints": {
            "max_cloud_pct": args.max_cloud_pct,
            "prefer_evening": args.prefer_evening,
        },
        "analysed": len(passes),
        "qualifying": len(ranked_opt),
        "rejected": rejected_counts,
        "ranked": ranked_opt,
        "pass_statuses": pass_statuses,
        "caveat": caveat,
    }
    score_id = await ctx.save_artifact("score", "score", payload)
    obs = {
        "status": "ok",
        "score_artifact_id": score_id,
        "mode": "optical",
        "constraints": payload["constraints"],
        "analysed": len(passes),
        "qualifying": len(ranked_opt),
        "rejected": rejected_counts,
        "ranked": ranked_opt[:5],
        "caveat": caveat,
    }
    best = ranked_opt[0]
    summary = (
        f"{len(passes)} analysed · {len(ranked_opt)} qualify · "
        f"best {best['pass_id']} (score {best['score']}/100, cloud {best['cloud_cover_pct']:.0f}%)"
    )
    return ToolOutput(
        observation=obs,
        summary=summary,
        artifact_id=score_id,
        artifact_kind="score",
        artifact_payload={"score_artifact_id": score_id, **payload},
    )
