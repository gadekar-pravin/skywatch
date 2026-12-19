from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.tools.common import RunContext, ToolOutput, make_error

CELESTRAK_GP_URL = "https://celestrak.org/NORAD/elements/gp.php"
CELESTRAK_TTL_SECONDS = 7200  # >= 2 hours per CelesTrak guidance


class ResolveTleArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    satellite_query: str | None = Field(
        default=None,
        min_length=1,
        max_length=80,
        description="Satellite name to search (e.g. 'ISS (ZARYA)', 'NOAA 19').",
    )
    norad_id: int | None = Field(
        default=None,
        ge=1,
        le=999999,
        description="Exact NORAD catalog number (e.g. 25544 for ISS).",
    )

    @model_validator(mode="after")
    def exactly_one(self) -> "ResolveTleArgs":
        has_q = self.satellite_query is not None and bool(self.satellite_query.strip())
        has_id = self.norad_id is not None
        if has_q == has_id:
            raise ValueError(
                "Provide exactly one of 'satellite_query' or 'norad_id' (not both and not neither)."
            )
        return self


def _load_fallback_snapshot(ctx: RunContext) -> dict[str, Any]:
    path = ctx.settings.fallback_tles_path
    if not path.exists():
        return {"satellites": {}, "name_searches": {}}
    return json.loads(path.read_text(encoding="utf-8"))


def _is_debris_or_rb(name: str) -> bool:
    upper = f" {name.upper()} "
    return " DEB " in upper or " R/B " in upper or upper.endswith(" DEB ") or upper.endswith(" R/B ")


def _rank_candidates(query: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    q_up = query.strip().upper()

    def score_key(item: dict[str, Any]) -> tuple[int, int, int, str]:
        name = str(item.get("OBJECT_NAME") or "").strip()
        n_up = name.upper()
        debris = 1 if _is_debris_or_rb(name) else 0
        if n_up == q_up:
            match_rank = 0
        elif n_up.startswith(q_up):
            match_rank = 1
        else:
            match_rank = 2
        return (debris, match_rank, len(name), n_up)

    return sorted(items, key=score_key)


def _tle_epoch_from_line1(line1: str) -> datetime:
    """Parse TLE epoch (columns 19-32: YYDDD.DDDDDDDD) to UTC datetime."""
    epoch_field = line1[18:32].strip()
    yy = int(epoch_field[:2])
    year = 2000 + yy if yy < 57 else 1900 + yy
    day_of_year = float(epoch_field[2:])
    from datetime import timedelta

    return datetime(year, 1, 1, tzinfo=timezone.utc) + timedelta(days=day_of_year - 1.0)


async def _fetch_tle_by_norad(
    norad_id: int, ctx: RunContext
) -> tuple[dict[str, Any] | None, str | None]:
    """Return (tle_dict, error_code_or_none)."""
    cache_key = f"celestrak:catnr:{norad_id}"

    async def _fetch() -> tuple[Any, bool]:
        resp = await ctx.http.get(
            CELESTRAK_GP_URL,
            params={"CATNR": str(norad_id), "FORMAT": "TLE"},
            headers={"User-Agent": ctx.settings.user_agent},
            timeout=12.0,
        )
        body = resp.text.strip()
        if resp.status_code == 404 or "No GP data found" in body:
            return {"not_found": True}, True
        resp.raise_for_status()
        lines = [ln.strip() for ln in body.splitlines() if ln.strip()]
        if len(lines) < 3 or not lines[1].startswith("1 ") or not lines[2].startswith("2 "):
            return {"not_found": True}, True
        return {"name": lines[0], "line1": lines[1], "line2": lines[2]}, False

    try:
        payload, is_neg, cache_hit = await ctx.db.cached_fetch(
            cache_key, CELESTRAK_TTL_SECONDS, _fetch, negative_ttl_seconds=600
        )
        if is_neg or payload.get("not_found"):
            return None, "NO_MATCH"
        epoch_dt = _tle_epoch_from_line1(payload["line1"])
        return {
            "norad_id": norad_id,
            "name": payload["name"],
            "line1": payload["line1"],
            "line2": payload["line2"],
            "epoch_utc": epoch_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "source": "celestrak_cache" if cache_hit else "celestrak",
        }, None
    except httpx.HTTPError:
        # Fallback to bundled snapshot if available
        snap = _load_fallback_snapshot(ctx)
        fb = snap.get("satellites", {}).get(str(norad_id))
        if fb is not None:
            return {
                "norad_id": int(fb["norad_id"]),
                "name": fb["name"],
                "line1": fb["line1"],
                "line2": fb["line2"],
                "epoch_utc": fb["epoch_utc"],
                "source": "fallback",
            }, None
        return None, "UPSTREAM_UNAVAILABLE"


async def resolve_and_fetch_tle(args: ResolveTleArgs, ctx: RunContext) -> ToolOutput:
    if args.norad_id is not None:
        tle, err = await _fetch_tle_by_norad(args.norad_id, ctx)
        if err == "NO_MATCH":
            return make_error(
                "NO_MATCH",
                f"No active orbital elements found on CelesTrak for NORAD ID {args.norad_id}.",
                "Verify the NORAD catalog number or search by satellite_query.",
                recovery_action={
                    "tool": "resolve_and_fetch_tle",
                    "details": "Search by satellite_query or check NORAD ID.",
                },
            )
        if err == "UPSTREAM_UNAVAILABLE" or tle is None:
            return make_error(
                "UPSTREAM_UNAVAILABLE",
                f"CelesTrak could not be reached for NORAD ID {args.norad_id} and no fallback exists.",
                "Retry once or use a curated satellite such as ISS (25544) or NOAA 19 (33591).",
                recovery_action={"tool": "resolve_and_fetch_tle", "details": "Retry once."},
            )
        return await _store_tle_output(ctx, tle)

    # Name search path
    query = str(args.satellite_query).strip()
    cache_key = f"celestrak:name:{query.upper()}"

    async def _fetch_search() -> tuple[Any, bool]:
        resp = await ctx.http.get(
            CELESTRAK_GP_URL,
            params={"NAME": query.upper(), "FORMAT": "JSON"},
            headers={"User-Agent": ctx.settings.user_agent},
            timeout=12.0,
        )
        body = resp.text.strip()
        if resp.status_code == 404 or "No GP data found" in body:
            return [], True
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, list) or not data:
            return [], True
        return data, False

    try:
        items, is_neg, _ = await ctx.db.cached_fetch(
            cache_key, CELESTRAK_TTL_SECONDS, _fetch_search, negative_ttl_seconds=600
        )
    except (httpx.HTTPError, ValueError):
        snap = _load_fallback_snapshot(ctx)
        items = snap.get("name_searches", {}).get(query.upper(), [])
        is_neg = len(items) == 0
        if is_neg:
            # Also scan bundled satellites by substring
            matches = [
                {
                    "OBJECT_NAME": s["name"],
                    "NORAD_CAT_ID": s["norad_id"],
                    "OBJECT_ID": s.get("object_id", ""),
                }
                for s in snap.get("satellites", {}).values()
                if query.upper() in s["name"].upper()
            ]
            items = matches
            is_neg = len(items) == 0
            if is_neg:
                return make_error(
                    "UPSTREAM_UNAVAILABLE",
                    f"CelesTrak search for '{query}' failed and no fallback match exists.",
                    "Retry once or supply an exact norad_id (e.g. 25544 for ISS).",
                    recovery_action={"tool": "resolve_and_fetch_tle", "details": "Retry with norad_id."},
                )

    if is_neg or not items:
        return make_error(
            "NO_MATCH",
            f"No satellites matched '{query}' on CelesTrak.",
            "Check the satellite name or supply an exact norad_id (e.g. 25544 for ISS).",
            recovery_action={"tool": "resolve_and_fetch_tle", "details": "Try another name or norad_id."},
        )

    ranked = _rank_candidates(query, items)
    exact_matches = [
        x for x in ranked if str(x.get("OBJECT_NAME") or "").strip().upper() == query.upper()
    ]
    if len(exact_matches) == 1:
        chosen_id = int(exact_matches[0]["NORAD_CAT_ID"])
        tle, err = await _fetch_tle_by_norad(chosen_id, ctx)
        if err == "NO_MATCH":
            return make_error(
                "NO_MATCH",
                f"Matched '{exact_matches[0]['OBJECT_NAME']}' (NORAD {chosen_id}) but TLE fetch returned no GP data.",
                "Verify the NORAD catalog number or try another satellite.",
            )
        if err == "UPSTREAM_UNAVAILABLE" or tle is None:
            return make_error(
                "UPSTREAM_UNAVAILABLE",
                f"Matched '{exact_matches[0]['OBJECT_NAME']}' (NORAD {chosen_id}) but CelesTrak TLE fetch failed.",
                "Retry once or use a curated satellite with fallback TLE.",
                recovery_action={"tool": "resolve_and_fetch_tle", "details": f"Retry with norad_id={chosen_id}."},
            )
        return await _store_tle_output(ctx, tle)

    candidates = [
        {
            "name": str(x.get("OBJECT_NAME") or "").strip(),
            "norad_id": int(x["NORAD_CAT_ID"]),
            "object_id": x.get("OBJECT_ID"),
        }
        for x in ranked[:8]
        if x.get("NORAD_CAT_ID") is not None
    ]
    return make_error(
        "AMBIGUOUS_TARGET",
        f"'{query}' matches {len(items)} objects on CelesTrak.",
        "Re-call resolve_and_fetch_tle with the exact norad_id for the intended satellite.",
        recovery_action={
            "tool": "resolve_and_fetch_tle",
            "details": "Pick the intended norad_id from candidates and re-call with norad_id.",
        },
        extra={"candidates": candidates},
    )


async def _store_tle_output(ctx: RunContext, tle: dict[str, Any]) -> ToolOutput:
    epoch_dt = datetime.fromisoformat(tle["epoch_utc"].replace("Z", "+00:00"))
    age_hours = round(max(0.0, (ctx.now_utc - epoch_dt).total_seconds() / 3600.0), 1)
    warnings: list[dict[str, str]] = []
    if age_hours > 7 * 24:
        warnings.append(
            {
                "code": "STALE_DATA",
                "message": f"TLE epoch is {age_hours / 24.0:.1f} days old; predictions may drift.",
            }
        )
    payload = {**tle, "age_hours": age_hours, "warnings": warnings}
    tle_id = await ctx.save_artifact("tle", "tle", payload)
    obs = {
        "status": "ok",
        "tle_artifact_id": tle_id,
        "name": tle["name"],
        "norad_id": tle["norad_id"],
        "epoch_utc": tle["epoch_utc"],
        "age_hours": age_hours,
        "source": tle["source"],
        "warnings": warnings,
    }
    summary = (
        f"{tle['name']} #{tle['norad_id']} · epoch {tle['epoch_utc']} "
        f"({age_hours:.1f} h old, {tle['source']})"
    )
    return ToolOutput(
        observation=obs,
        summary=summary,
        artifact_id=tle_id,
        artifact_kind="tle",
        artifact_payload={"tle_artifact_id": tle_id, **payload},
    )
