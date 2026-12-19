from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field

from app.tools.common import RunContext, ToolOutput, make_error

OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
NOAA_KP_URL = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json"
WEATHER_TTL_SECONDS = 900  # 15 min
KP_TTL_SECONDS = 900  # 15 min


class WeatherArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pass_artifact_id: str = Field(
        ...,
        min_length=1,
        description="Pass artifact ID from predict_satellite_passes (e.g. 'pass_1').",
    )
    include_space_weather: bool = Field(
        default=True,
        description="Whether to also fetch latest observed NOAA SWPC planetary Kp index.",
    )


def _kp_label(kp_value: float) -> str:
    if kp_value < 4.0:
        return "Quiet"
    if kp_value < 5.0:
        return "Unsettled"
    if kp_value < 6.0:
        return "G1 Minor Storm"
    if kp_value < 7.0:
        return "G2 Moderate Storm"
    return "G3+ Strong Storm"


def parse_noaa_kp_payload(data: Any) -> dict[str, Any] | None:
    """Defensively parse both current object-array and legacy header+list SWPC Kp JSON."""
    if not isinstance(data, list) or not data:
        return None

    # Current format: [{"time_tag": "2026-12-19T06:00:00", "Kp": 1.0, ...}, ...]
    if isinstance(data[-1], dict):
        for row in reversed(data):
            if not isinstance(row, dict):
                continue
            raw_kp = row.get("Kp") if "Kp" in row else row.get("kp")
            time_tag = row.get("time_tag")
            if raw_kp is not None and time_tag is not None:
                val = float(raw_kp)
                return {
                    "latest": round(val, 2),
                    "time_tag": str(time_tag),
                    "label": _kp_label(val),
                }
        return None

    # Legacy format: [["time_tag", "Kp", ...], ["2026-...", "1.00", ...]]
    if isinstance(data[0], list) and len(data) >= 2:
        header = [str(h).lower() for h in data[0]]
        try:
            idx_t = header.index("time_tag")
            idx_k = header.index("kp")
        except ValueError:
            idx_t, idx_k = 0, 1
        for row in reversed(data[1:]):
            if isinstance(row, list) and len(row) > max(idx_t, idx_k):
                try:
                    val = float(row[idx_k])
                    return {
                        "latest": round(val, 2),
                        "time_tag": str(row[idx_t]),
                        "label": _kp_label(val),
                    }
                except (TypeError, ValueError):
                    continue
    return None


async def fetch_latest_kp(ctx_db, http: httpx.AsyncClient) -> dict[str, Any] | None:
    cache_key = "noaa:kp:latest"

    async def _fetch() -> tuple[Any, bool]:
        resp = await http.get(NOAA_KP_URL, timeout=10.0)
        resp.raise_for_status()
        parsed = parse_noaa_kp_payload(resp.json())
        return parsed, parsed is None

    payload, is_neg, _ = await ctx_db.cached_fetch(
        cache_key, KP_TTL_SECONDS, _fetch, negative_ttl_seconds=120
    )
    if is_neg or not payload:
        return None
    return payload


async def get_sky_weather_and_space_weather(
    args: WeatherArgs, ctx: RunContext
) -> ToolOutput:
    pass_art = ctx.get_artifact(args.pass_artifact_id, expected_kind="passes")
    if pass_art is None:
        return make_error(
            "ARTIFACT_NOT_FOUND",
            f"Unknown pass_artifact_id '{args.pass_artifact_id}'.",
            "Call predict_satellite_passes first or supply a valid pass artifact ID.",
            recovery_action={
                "tool": "predict_satellite_passes",
                "details": "Compute passes before fetching pass-aligned weather.",
            },
            extra={"valid_pass_ids": ctx.list_artifact_ids("passes")},
        )

    loc = pass_art["location"]
    lat = float(loc["latitude"])
    lon = float(loc["longitude"])
    hours_ahead = int(pass_art.get("hours_ahead", 72))
    forecast_days = min(16, math.ceil(hours_ahead / 24.0) + 1)

    wx_cache_key = f"openmeteo:wx:{lat:.3f}:{lon:.3f}:{forecast_days}"

    async def _fetch_wx() -> tuple[Any, bool]:
        resp = await ctx.http.get(
            OPEN_METEO_FORECAST_URL,
            params={
                "latitude": lat,
                "longitude": lon,
                "hourly": "cloud_cover,visibility",
                "timezone": "UTC",
                "forecast_days": forecast_days,
            },
            timeout=10.0,
        )
        resp.raise_for_status()
        data = resp.json()
        return data, "hourly" not in data

    try:
        wx_data, is_neg, _ = await ctx.db.cached_fetch(
            wx_cache_key, WEATHER_TTL_SECONDS, _fetch_wx, negative_ttl_seconds=120
        )
        if is_neg or "hourly" not in wx_data:
            raise ValueError("Missing 'hourly' field in Open-Meteo response")
    except (httpx.HTTPError, ValueError) as exc:
        return make_error(
            "UPSTREAM_UNAVAILABLE",
            f"Open-Meteo weather forecast failed: {exc}",
            (
                "Retry once. For radio passes, you may call score_viewing_windows in "
                "observation_mode='radio' without weather."
            ),
            recovery_action={
                "tool": "get_sky_weather_and_space_weather",
                "details": "Retry once or switch to radio scoring if appropriate.",
            },
        )

    hourly = wx_data["hourly"]
    times = hourly.get("time") or []
    clouds = hourly.get("cloud_cover") or []
    visibilities = hourly.get("visibility") or []

    hourly_map: dict[str, dict[str, Any]] = {}
    hourly_series: list[dict[str, Any]] = []
    for idx, t_str in enumerate(times):
        # Open-Meteo returns naive UTC strings like "2026-12-19T00:00" when timezone=UTC
        dt_utc = datetime.fromisoformat(str(t_str)).replace(tzinfo=timezone.utc)
        hour_key = dt_utc.strftime("%Y-%m-%dT%H:00Z")
        c_val = clouds[idx] if idx < len(clouds) else None
        v_val = visibilities[idx] if idx < len(visibilities) else None
        cloud_pct = float(c_val) if c_val is not None else None
        vis_km = round(float(v_val) / 1000.0, 1) if v_val is not None else None
        rec = {
            "time_utc": hour_key,
            "cloud_cover_pct": cloud_pct,
            "visibility_km": vis_km,
        }
        hourly_map[hour_key] = rec
        hourly_series.append(rec)

    per_pass: list[dict[str, Any]] = []
    for p in pass_art["passes"]:
        culm_dt = datetime.fromisoformat(p["culmination_utc"].replace("Z", "+00:00"))
        hour_key = culm_dt.strftime("%Y-%m-%dT%H:00Z")
        match = hourly_map.get(hour_key)
        per_pass.append(
            {
                "pass_id": p["pass_id"],
                "hour_utc": hour_key,
                "cloud_cover_pct": match["cloud_cover_pct"] if match else None,
                "visibility_km": match["visibility_km"] if match else None,
            }
        )

    warnings: list[dict[str, str]] = []
    kp_info: dict[str, Any] | None = None
    if args.include_space_weather:
        try:
            kp_info = await fetch_latest_kp(ctx.db, ctx.http)
            if kp_info is None:
                warnings.append(
                    {
                        "code": "KP_UNAVAILABLE",
                        "message": "NOAA SWPC Kp feed returned no parseable observations.",
                    }
                )
        except (httpx.HTTPError, ValueError, TypeError) as exc:
            warnings.append(
                {
                    "code": "KP_UNAVAILABLE",
                    "message": f"NOAA SWPC Kp request failed ({exc}); cloud forecast succeeded.",
                }
            )

    payload = {
        "pass_artifact_id": args.pass_artifact_id,
        "source": "open-meteo (UTC)",
        "forecast_days": forecast_days,
        "per_pass": per_pass,
        "hourly_series": hourly_series,
        "kp": kp_info,
        "warnings": warnings,
    }
    weather_artifact_id = await ctx.save_artifact("wx", "weather", payload)

    obs = {
        "status": "ok",
        "weather_artifact_id": weather_artifact_id,
        "pass_artifact_id": args.pass_artifact_id,
        "per_pass": per_pass[:8],
        "kp": kp_info,
        "warnings": warnings,
        "note": "Kp is the latest observed geomagnetic index, not a 72-hour forecast.",
    }
    preview = " · ".join(
        f"{x['pass_id']} {x['cloud_cover_pct']:.0f}%"
        if x["cloud_cover_pct"] is not None
        else f"{x['pass_id']} n/a"
        for x in per_pass[:3]
    )
    kp_txt = f"Kp {kp_info['latest']} ({kp_info['label']})" if kp_info else "Kp unavailable"
    summary = f"Cloud at {preview} · {kp_txt}"
    return ToolOutput(
        observation=obs,
        summary=summary,
        artifact_id=weather_artifact_id,
        artifact_kind="weather",
        artifact_payload={"weather_artifact_id": weather_artifact_id, **payload},
    )
