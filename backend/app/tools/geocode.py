from __future__ import annotations

from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field

from app.tools.common import RunContext, ToolOutput, make_error

GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
GEOCODE_TTL_SECONDS = 7 * 24 * 3600


class GeocodeArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str = Field(..., min_length=1, max_length=120, description="City or place name.")
    country_code: str | None = Field(
        default=None,
        min_length=2,
        max_length=2,
        description="Optional ISO-3166 alpha-2 country code (e.g. 'IN', 'US', 'GB').",
    )
    candidate_id: int | None = Field(
        default=None,
        ge=1,
        description="Optional Open-Meteo candidate ID from a prior AMBIGUOUS_TARGET response.",
    )


async def geocode_location(args: GeocodeArgs, ctx: RunContext) -> ToolOutput:
    norm_q = args.query.strip()
    cache_key = f"geocode:{norm_q.lower()}"

    async def _fetch() -> tuple[Any, bool]:
        resp = await ctx.http.get(
            GEOCODE_URL,
            params={"name": norm_q, "count": 10, "language": "en", "format": "json"},
            timeout=10.0,
        )
        resp.raise_for_status()
        data = resp.json()
        results = data.get("results") or []
        return results, len(results) == 0

    try:
        results, is_neg, _ = await ctx.db.cached_fetch(
            cache_key, GEOCODE_TTL_SECONDS, _fetch, negative_ttl_seconds=300
        )
    except (httpx.HTTPError, ValueError) as exc:
        return make_error(
            "UPSTREAM_UNAVAILABLE",
            f"Open-Meteo geocoding request failed: {exc}",
            "Retry once or check network connectivity.",
            recovery_action={"tool": "geocode_location", "details": "Retry once."},
        )

    if is_neg or not results:
        return make_error(
            "NO_MATCH",
            f"No location matched '{norm_q}'.",
            "Check spelling or try a larger nearby city.",
            recovery_action={"tool": "geocode_location", "details": "Retry with a valid city name."},
        )

    # 1. Exact candidate_id selection (resolves same-country ambiguity)
    if args.candidate_id is not None:
        matched = [r for r in results if int(r.get("id", -1)) == args.candidate_id]
        if not matched:
            return make_error(
                "NO_MATCH",
                f"candidate_id={args.candidate_id} not found for '{norm_q}'.",
                "Pick one of the candidate_id values returned by AMBIGUOUS_TARGET.",
                extra={"available_candidate_ids": [r.get("id") for r in results[:5]]},
            )
        chosen = matched[0]
        alternatives = [r for r in results if r is not chosen][:4]
        return await _build_geo_success(ctx, chosen, alternatives)

    # 2. Pre-filter by country_code BEFORE population ranking
    pool = list(results)
    if args.country_code:
        cc = args.country_code.upper()
        pool = [r for r in pool if str(r.get("country_code", "")).upper() == cc]
        if not pool:
            return make_error(
                "NO_MATCH",
                f"No match for '{norm_q}' in country_code='{cc}'.",
                "Re-call without country_code or check the ISO-2 country code.",
                extra={
                    "available_countries": sorted(
                        {str(r.get("country_code", "")).upper() for r in results if r.get("country_code")}
                    )
                },
            )

    # Sort descending by population (missing population treated as 0)
    pool.sort(key=lambda r: int(r.get("population") or 0), reverse=True)

    # 3. Single match or dominant population (>= 5x next candidate)
    if len(pool) == 1:
        return await _build_geo_success(ctx, pool[0], [])

    pop1 = int(pool[0].get("population") or 0)
    pop2 = int(pool[1].get("population") or 0)
    if pop1 > 0 and pop1 >= 5 * max(pop2, 1):
        return await _build_geo_success(ctx, pool[0], pool[1:4])

    # 4. Ambiguous
    candidates = [
        {
            "candidate_id": r.get("id"),
            "name": r.get("name"),
            "admin1": r.get("admin1"),
            "country_code": r.get("country_code"),
            "population": r.get("population"),
        }
        for r in pool[:5]
    ]
    return make_error(
        "AMBIGUOUS_TARGET",
        f"Location '{norm_q}' matches multiple comparable places.",
        "Re-call geocode_location with country_code or an exact candidate_id from candidates.",
        recovery_action={
            "tool": "geocode_location",
            "details": "Specify country_code or candidate_id.",
        },
        extra={"candidates": candidates},
    )


async def _build_geo_success(
    ctx: RunContext, chosen: dict[str, Any], alternatives: list[dict[str, Any]]
) -> ToolOutput:
    payload = {
        "name": chosen.get("name"),
        "admin1": chosen.get("admin1"),
        "country_code": chosen.get("country_code"),
        "country": chosen.get("country"),
        "latitude": float(chosen["latitude"]),
        "longitude": float(chosen["longitude"]),
        "elevation_m": float(chosen.get("elevation") or 0.0),
        "timezone": str(chosen.get("timezone") or "UTC"),
        "population": chosen.get("population"),
        "candidate_id": chosen.get("id"),
        "alternatives": [
            {
                "candidate_id": a.get("id"),
                "name": a.get("name"),
                "admin1": a.get("admin1"),
                "country_code": a.get("country_code"),
            }
            for a in alternatives
        ],
    }
    location_id = await ctx.save_artifact("geo", "location", payload)
    obs = {
        "status": "ok",
        "location_id": location_id,
        "name": payload["name"],
        "admin1": payload["admin1"],
        "country_code": payload["country_code"],
        "latitude": round(payload["latitude"], 5),
        "longitude": round(payload["longitude"], 5),
        "elevation_m": payload["elevation_m"],
        "timezone": payload["timezone"],
        "alternatives": payload["alternatives"],
    }
    summary = (
        f"{payload['name']}, {payload['country_code']} · "
        f"{payload['latitude']:.3f}°, {payload['longitude']:.3f}° · "
        f"{payload['elevation_m']:.0f} m · {payload['timezone']}"
    )
    return ToolOutput(
        observation=obs,
        summary=summary,
        artifact_id=location_id,
        artifact_kind="location",
        artifact_payload={"location_id": location_id, **payload},
    )
