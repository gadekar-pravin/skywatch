from __future__ import annotations

from datetime import UTC, datetime, timedelta

import httpx
import pytest
import respx

from app.config import Settings
from app.db import Database
from app.security import (
    SecretRedactor,
    build_ntfy_url,
    validate_discord_webhook,
    validate_ntfy_topic,
)
from app.tools.common import RunContext
from app.tools.registry import ToolRegistry
from app.tools.weather import parse_noaa_kp_payload

ISS_L1 = "1 25544U 98067A   26352.80371411  .00003464  00000+0  68857-4 0  9997"
ISS_L2 = "2 25544  51.6317 106.3619 0006934 142.9268 217.2201 15.49917851600376"
T0 = datetime(2026, 12, 19, 10, 0, 0, tzinfo=UTC)


@pytest.fixture
async def ctx(tmp_path):
    db = Database(tmp_path / "test.db")
    await db.connect()
    settings = Settings(
        GEMINI_API_KEY="AIzaSyFakeTestSecretKey1234567890",
        GEMINI_MODEL="gemini-3.8-flash",
        DISCORD_WEBHOOK_URL="",
        NTFY_TOPIC="",
    )
    async with httpx.AsyncClient() as http:
        yield RunContext(
            run_id="run_test_1",
            db=db,
            http=http,
            settings=settings,
            now_utc=T0,
            wall_clock=lambda: T0,
        )
    await db.close()


@pytest.fixture
def registry():
    return ToolRegistry()


@respx.mock
async def test_geocode_dominant_city_and_ambiguity(ctx, registry):
    # Pune, IN (3.12M) vs Pune, TL (small) -> auto-picks Pune, IN
    respx.get("https://geocoding-api.open-meteo.com/v1/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "results": [
                    {
                        "id": 1259229,
                        "name": "Pune",
                        "latitude": 18.51957,
                        "longitude": 73.85535,
                        "elevation": 554.0,
                        "country_code": "IN",
                        "admin1": "Maharashtra",
                        "timezone": "Asia/Kolkata",
                        "population": 3124458,
                    },
                    {
                        "id": 1944337,
                        "name": "Pune",
                        "latitude": -9.36,
                        "longitude": 124.31,
                        "elevation": 330.0,
                        "country_code": "TL",
                        "timezone": "Asia/Dili",
                        "population": 500,
                    },
                ]
            },
        )
    )
    out = await registry.dispatch("geocode_location", {"query": "Pune"}, ctx)
    assert not out.is_error
    assert out.observation["location_id"] == "geo_1"
    assert out.observation["country_code"] == "IN"

    # Country pre-filter BEFORE population ranking -> picks Pune, TL
    out_tl = await registry.dispatch(
        "geocode_location", {"query": "Pune", "country_code": "TL"}, ctx
    )
    assert not out_tl.is_error
    assert out_tl.observation["country_code"] == "TL"


@respx.mock
async def test_geocode_same_country_ambiguity_and_candidate_id(ctx, registry):
    respx.get("https://geocoding-api.open-meteo.com/v1/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "results": [
                    {
                        "id": 4409896,
                        "name": "Springfield",
                        "latitude": 37.21,
                        "longitude": -93.29,
                        "elevation": 396.0,
                        "country_code": "US",
                        "admin1": "Missouri",
                        "timezone": "America/Chicago",
                        "population": 169000,
                    },
                    {
                        "id": 4250542,
                        "name": "Springfield",
                        "latitude": 39.80,
                        "longitude": -89.64,
                        "elevation": 182.0,
                        "country_code": "US",
                        "admin1": "Illinois",
                        "timezone": "America/Chicago",
                        "population": 114000,
                    },
                ]
            },
        )
    )
    out = await registry.dispatch(
        "geocode_location", {"query": "Springfield", "country_code": "US"}, ctx
    )
    assert out.is_error
    assert out.error_code == "AMBIGUOUS_TARGET"
    assert len(out.observation["error"]["candidates"]) == 2

    out2 = await registry.dispatch(
        "geocode_location",
        {"query": "Springfield", "country_code": "US", "candidate_id": 4250542},
        ctx,
    )
    assert not out2.is_error
    assert out2.observation["admin1"] == "Illinois"


@respx.mock
async def test_celestrak_ambiguity_exact_match_and_404_plain_text(ctx, registry):
    # Ambiguous search "ISS" returns 3 objects including debris -> AMBIGUOUS_TARGET with debris last
    respx.get("https://celestrak.org/NORAD/elements/gp.php", params={"NAME": "ISS", "FORMAT": "JSON"}).mock(
        return_value=httpx.Response(
            200,
            json=[
                {"OBJECT_NAME": "ISS DEB", "NORAD_CAT_ID": 49001, "OBJECT_ID": "2021-001B"},
                {"OBJECT_NAME": "UME (ISS)", "NORAD_CAT_ID": 8709, "OBJECT_ID": "1976-019A"},
                {"OBJECT_NAME": "ISS (ZARYA)", "NORAD_CAT_ID": 25544, "OBJECT_ID": "1998-067A"},
            ],
        )
    )
    out_amb = await registry.dispatch("resolve_and_fetch_tle", {"satellite_query": "ISS"}, ctx)
    assert out_amb.is_error
    assert out_amb.error_code == "AMBIGUOUS_TARGET"
    cands = out_amb.observation["error"]["candidates"]
    assert cands[-1]["name"] == "ISS DEB"

    # Direct fetch by NORAD 25544 (testing lax string coercion "25544")
    respx.get("https://celestrak.org/NORAD/elements/gp.php", params={"CATNR": "25544", "FORMAT": "TLE"}).mock(
        return_value=httpx.Response(200, text=f"ISS (ZARYA)\n{ISS_L1}\n{ISS_L2}\n")
    )
    out_id = await registry.dispatch("resolve_and_fetch_tle", {"norad_id": "25544"}, ctx)
    assert not out_id.is_error
    assert out_id.observation["tle_artifact_id"] == "tle_1"
    assert out_id.observation["norad_id"] == 25544

    # Exact case-insensitive OBJECT_NAME match resolves automatically via CATNR
    respx.get(
        "https://celestrak.org/NORAD/elements/gp.php",
        params={"NAME": "ISS (ZARYA)", "FORMAT": "JSON"},
    ).mock(
        return_value=httpx.Response(
            200,
            json=[
                {"OBJECT_NAME": "ISS (ZARYA)", "NORAD_CAT_ID": 25544, "OBJECT_ID": "1998-067A"},
                {"OBJECT_NAME": "ISS (ZARYA) DEB", "NORAD_CAT_ID": 99990, "OBJECT_ID": "1998-067Z"},
            ],
        )
    )
    out_exact = await registry.dispatch(
        "resolve_and_fetch_tle", {"satellite_query": "iss (zarya)"}, ctx
    )
    assert not out_exact.is_error
    assert out_exact.observation["norad_id"] == 25544

    # Verified CelesTrak miss: HTTP 404 plain text "No GP data found" -> NO_MATCH
    respx.get(
        "https://celestrak.org/NORAD/elements/gp.php",
        params={"NAME": "ZZZNOTASAT", "FORMAT": "JSON"},
    ).mock(return_value=httpx.Response(404, text="No GP data found"))
    out_miss = await registry.dispatch(
        "resolve_and_fetch_tle", {"satellite_query": "ZZZNOTASAT"}, ctx
    )
    assert out_miss.is_error
    assert out_miss.error_code == "NO_MATCH"

    # Non-exact singleton stays AMBIGUOUS_TARGET (strict SPEC §4.2)
    respx.get(
        "https://celestrak.org/NORAD/elements/gp.php",
        params={"NAME": "ZARYA", "FORMAT": "JSON"},
    ).mock(
        return_value=httpx.Response(
            200,
            json=[{"OBJECT_NAME": "ISS (ZARYA)", "NORAD_CAT_ID": 25544, "OBJECT_ID": "1998-067A"}],
        )
    )
    out_single_nonexact = await registry.dispatch(
        "resolve_and_fetch_tle", {"satellite_query": "ZARYA"}, ctx
    )
    assert out_single_nonexact.is_error and out_single_nonexact.error_code == "AMBIGUOUS_TARGET"

    # Exact match whose CATNR fetch returns 404 propagates NO_MATCH (does not fall back to AMBIGUOUS_TARGET)
    respx.get(
        "https://celestrak.org/NORAD/elements/gp.php",
        params={"NAME": "GHOSTSAT", "FORMAT": "JSON"},
    ).mock(
        return_value=httpx.Response(
            200,
            json=[{"OBJECT_NAME": "GHOSTSAT", "NORAD_CAT_ID": 88888, "OBJECT_ID": "2026-001A"}],
        )
    )
    respx.get(
        "https://celestrak.org/NORAD/elements/gp.php",
        params={"CATNR": "88888", "FORMAT": "TLE"},
    ).mock(return_value=httpx.Response(404, text="No GP data found"))
    out_ghost = await registry.dispatch(
        "resolve_and_fetch_tle", {"satellite_query": "GHOSTSAT"}, ctx
    )
    assert out_ghost.is_error and out_ghost.error_code == "NO_MATCH"

    # Extra unknown field forbidden + both args forbidden
    out_extra = await registry.dispatch(
        "resolve_and_fetch_tle", {"norad_id": 25544, "bogus": 1}, ctx
    )
    assert out_extra.error_code == "VALIDATION_ERROR"
    out_both = await registry.dispatch(
        "resolve_and_fetch_tle", {"norad_id": 25544, "satellite_query": "ISS"}, ctx
    )
    assert out_both.error_code == "VALIDATION_ERROR"


@respx.mock
async def test_celestrak_outage_fallback_and_stale_warning(ctx, registry):
    # Force T0 to be 10 days after fallback epoch so STALE_DATA warning fires
    ctx.now_utc = T0 + timedelta(days=10)
    respx.get(
        "https://celestrak.org/NORAD/elements/gp.php",
        params={"CATNR": "25544", "FORMAT": "TLE"},
    ).mock(side_effect=httpx.ConnectError("CelesTrak unreachable"))

    out = await registry.dispatch("resolve_and_fetch_tle", {"norad_id": 25544}, ctx)
    assert not out.is_error
    assert out.observation["source"] == "fallback"
    assert any(w["code"] == "STALE_DATA" for w in out.observation["warnings"])


@respx.mock
async def test_weather_partial_failure_and_scoring_workflow(ctx, registry):
    # Seed location and TLE artifacts directly
    geo_id = await ctx.save_artifact(
        "geo",
        "location",
        {
            "name": "Pune",
            "country_code": "IN",
            "latitude": 18.51957,
            "longitude": 73.85535,
            "elevation_m": 554.0,
            "timezone": "Asia/Kolkata",
        },
    )
    tle_id = await ctx.save_artifact(
        "tle",
        "tle",
        {
            "name": "ISS (ZARYA)",
            "norad_id": 25544,
            "line1": ISS_L1,
            "line2": ISS_L2,
            "epoch_utc": "2026-12-18T19:17:20Z",
            "source": "celestrak",
        },
    )

    # Predict passes (using lax string coercion "72" and "15")
    p_out = await registry.dispatch(
        "predict_satellite_passes",
        {
            "location_id": geo_id,
            "tle_artifact_id": tle_id,
            "hours_ahead": "72",
            "min_elevation_deg": "15",
            "downlink_mhz": 145.8,
        },
        ctx,
    )
    assert not p_out.is_error
    pass_id_art = p_out.observation["pass_artifact_id"]

    # Build hourly Open-Meteo fixture covering 96 hours from T0 with 40% clouds
    times = [(T0 + timedelta(hours=h)).strftime("%Y-%m-%dT%H:00") for h in range(96)]
    clouds = [40 for _ in times]
    vis = [20000 for _ in times]

    # Partial failure: Open-Meteo OK, NOAA Kp 503 -> status ok + kp=None + KP_UNAVAILABLE warning
    respx.get("https://api.open-meteo.com/v1/forecast").mock(
        return_value=httpx.Response(
            200,
            json={"hourly": {"time": times, "cloud_cover": clouds, "visibility": vis}},
        )
    )
    respx.get("https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json").mock(
        return_value=httpx.Response(503, text="Service Unavailable")
    )

    w_out = await registry.dispatch(
        "get_sky_weather_and_space_weather", {"pass_artifact_id": pass_id_art}, ctx
    )
    assert not w_out.is_error
    assert w_out.observation["kp"] is None
    assert any(w["code"] == "KP_UNAVAILABLE" for w in w_out.observation["warnings"])
    wx_id_art = w_out.observation["weather_artifact_id"]

    # Radio mode works without weather AND carries grounded doppler_khz on ranked rows
    s_radio = await registry.dispatch(
        "score_viewing_windows",
        {"pass_artifact_id": pass_id_art, "observation_mode": "radio"},
        ctx,
    )
    assert not s_radio.is_error
    assert s_radio.observation["score_artifact_id"] == "score_1"
    assert s_radio.observation["qualifying"] == p_out.observation["passes_found"]
    assert all("doppler_khz" in r for r in s_radio.observation["ranked"])

    # Optical mode with max_cloud_pct=10 fails cleanly with NO_QUALIFYING_PASSES (clouds are 40%)
    s_strict = await registry.dispatch(
        "score_viewing_windows",
        {
            "pass_artifact_id": pass_id_art,
            "weather_artifact_id": wx_id_art,
            "observation_mode": "optical",
            "max_cloud_pct": 10,
        },
        ctx,
    )
    assert s_strict.is_error
    assert s_strict.error_code == "NO_QUALIFYING_PASSES"

    # Optical mode SUCCESS path with max_cloud_pct=50 (dark sunlit pass qualifies)
    # Seed a dark sunlit pass explicitly so this test is deterministic across TLE epochs
    opt_pass_id = await ctx.save_artifact(
        "pass",
        "passes",
        {
            "location_id": geo_id,
            "tle_artifact_id": tle_id,
            "location": {
                "name": "Pune",
                "country_code": "IN",
                "latitude": 18.51957,
                "longitude": 73.85535,
                "elevation_m": 554.0,
                "timezone": "Asia/Kolkata",
            },
            "satellite": {"name": "ISS (ZARYA)", "norad_id": 25544, "epoch_utc": "2026-12-18T19:17:20Z", "source": "celestrak"},
            "hours_ahead": 72,
            "passes": [
                {
                    "pass_id": "P1",
                    "aos_utc": "2026-12-19T14:09:00Z",
                    "culmination_utc": "2026-12-19T14:12:00Z",
                    "closest_approach_utc": "2026-12-19T14:12:00Z",
                    "los_utc": "2026-12-19T14:15:00Z",
                    "aos_local": "2026-12-19 19:39:00 IST",
                    "culmination_local": "2026-12-19 19:42:00 IST",
                    "los_local": "2026-12-19 19:45:00 IST",
                    "duration_seconds": 360.0,
                    "duration_text": "6m 00s",
                    "max_elevation_deg": 58.4,
                    "aos_azimuth_deg": 152.0,
                    "culmination_azimuth_deg": 86.0,
                    "los_azimuth_deg": 24.0,
                    "observer_sun_alt_deg": -21.0,
                    "sunlit_fraction": 0.84,
                    "shadow_transitions": [{"time_utc": "2026-12-19T14:14:00Z", "state": "eclipsed"}],
                    "clipped_start": False,
                    "clipped_end": False,
                }
            ],
        },
    )
    opt_wx_id = await ctx.save_artifact(
        "wx",
        "weather",
        {
            "pass_artifact_id": opt_pass_id,
            "per_pass": [{"pass_id": "P1", "hour_utc": "2026-12-19T14:00Z", "cloud_cover_pct": 12.0, "visibility_km": 24.0}],
            "hourly_series": [],
            "kp": {"latest": 1.0, "time_tag": "2026-12-19T06:00:00", "label": "Quiet"},
            "warnings": [],
        },
    )
    s_opt_ok = await registry.dispatch(
        "score_viewing_windows",
        {
            "pass_artifact_id": opt_pass_id,
            "weather_artifact_id": opt_wx_id,
            "observation_mode": "optical",
            "max_cloud_pct": 35.0,
            "prefer_evening": True,
        },
        ctx,
    )
    assert not s_opt_ok.is_error
    assert s_opt_ok.observation["qualifying"] == 1
    assert s_opt_ok.observation["ranked"][0]["pass_id"] == "P1"
    assert s_opt_ok.observation["ranked"][0]["score"] > 70.0
    assert "brightness" in s_opt_ok.observation["caveat"]

    # Null cloud cover -> cloud_unknown rejection with accurate hint (not "no dark sunlit passes")
    null_wx_id = await ctx.save_artifact(
        "wx",
        "weather",
        {
            "pass_artifact_id": opt_pass_id,
            "per_pass": [{"pass_id": "P1", "hour_utc": "2026-12-19T14:00Z", "cloud_cover_pct": None, "visibility_km": None}],
            "hourly_series": [],
            "kp": None,
            "warnings": [],
        },
    )
    s_null = await registry.dispatch(
        "score_viewing_windows",
        {
            "pass_artifact_id": opt_pass_id,
            "weather_artifact_id": null_wx_id,
            "observation_mode": "optical",
            "max_cloud_pct": 35.0,
        },
        ctx,
    )
    assert s_null.is_error and s_null.error_code == "NO_QUALIFYING_PASSES"
    assert s_null.observation["error"]["rejected"]["cloud_unknown"] == 1
    assert "cloud-cover forecast data" in s_null.observation["error"]["hint"]

    # Optical mode without weather_artifact_id -> VALIDATION_ERROR
    s_nowx = await registry.dispatch(
        "score_viewing_windows",
        {"pass_artifact_id": pass_id_art, "observation_mode": "optical"},
        ctx,
    )
    assert s_nowx.error_code == "VALIDATION_ERROR"


@respx.mock
async def test_weather_openmeteo_outage_and_artifact_not_found(ctx, registry):
    # ARTIFACT_NOT_FOUND checks
    bad_pass = await registry.dispatch(
        "predict_satellite_passes", {"location_id": "geo_99", "tle_artifact_id": "tle_99"}, ctx
    )
    assert bad_pass.is_error and bad_pass.error_code == "ARTIFACT_NOT_FOUND"

    # Tool-level Tromsø zero-pass -> NO_QUALIFYING_PASSES
    tromso_id = await ctx.save_artifact(
        "geo",
        "location",
        {
            "name": "Tromso",
            "country_code": "NO",
            "latitude": 69.65,
            "longitude": 18.96,
            "elevation_m": 10.0,
            "timezone": "Europe/Oslo",
        },
    )
    tle_id = await ctx.save_artifact(
        "tle",
        "tle",
        {
            "name": "ISS (ZARYA)",
            "norad_id": 25544,
            "line1": ISS_L1,
            "line2": ISS_L2,
            "epoch_utc": "2026-12-18T19:17:20Z",
            "source": "celestrak",
        },
    )
    zero_out = await registry.dispatch(
        "predict_satellite_passes",
        {"location_id": tromso_id, "tle_artifact_id": tle_id, "min_elevation_deg": 5.0},
        ctx,
    )
    assert zero_out.is_error and zero_out.error_code == "NO_QUALIFYING_PASSES"

    # Open-Meteo down -> UPSTREAM_UNAVAILABLE
    fake_pass_id = await ctx.save_artifact(
        "pass",
        "passes",
        {
            "location": {"latitude": 18.52, "longitude": 73.86, "name": "Pune", "timezone": "Asia/Kolkata"},
            "hours_ahead": 72,
            "passes": [],
        },
    )
    respx.get("https://api.open-meteo.com/v1/forecast").mock(
        return_value=httpx.Response(503, text="Upstream down")
    )
    wx_fail = await registry.dispatch(
        "get_sky_weather_and_space_weather", {"pass_artifact_id": fake_pass_id}, ctx
    )
    assert wx_fail.is_error and wx_fail.error_code == "UPSTREAM_UNAVAILABLE"


def test_parse_noaa_kp_both_formats():
    obj_fmt = [
        {"time_tag": "2026-12-19T03:00:00", "Kp": 1.0},
        {"time_tag": "2026-12-19T06:00:00", "Kp": 5.33},
    ]
    parsed = parse_noaa_kp_payload(obj_fmt)
    assert parsed is not None and parsed["latest"] == 5.33 and "G1" in parsed["label"]

    legacy_fmt = [
        ["time_tag", "Kp", "a_running", "station_count"],
        ["2026-12-19 06:00:00.000", "2.67", "12", "8"],
    ]
    parsed2 = parse_noaa_kp_payload(legacy_fmt)
    assert parsed2 is not None and parsed2["latest"] == 2.67 and parsed2["label"] == "Quiet"


async def test_create_sky_alert_validation_and_multi_run_uniqueness(ctx, registry):
    # Unconfigured ntfy -> VALIDATION_ERROR
    out_ntfy = await registry.dispatch(
        "create_sky_alert",
        {"rule_type": "kp_threshold", "kp_threshold": 5.0, "channel": "ntfy"},
        ctx,
    )
    assert out_ntfy.is_error and out_ntfy.error_code == "VALIDATION_ERROR"

    # Missing required fields for pass_countdown -> VALIDATION_ERROR listing missing fields
    out_bad = await registry.dispatch(
        "create_sky_alert",
        {"rule_type": "pass_countdown", "lead_minutes": 15, "channel": "in_app"},
        ctx,
    )
    assert out_bad.is_error and out_bad.error_code == "VALIDATION_ERROR"

    # Valid kp_threshold in_app across two runs -> unique alert_ids in SQLite,
    # and prior failed attempts did NOT burn alert_1
    out_kp1 = await registry.dispatch(
        "create_sky_alert",
        {"rule_type": "kp_threshold", "kp_threshold": 5.0, "channel": "in_app"},
        ctx,
    )
    assert not out_kp1.is_error
    assert out_kp1.observation["alert_artifact_id"] == "alert_1"
    assert out_kp1.observation["fires_at_utc"] is None

    # Seed location, TLE, and pass for pass_countdown + live_proximity tests
    geo_id = await ctx.save_artifact(
        "geo",
        "location",
        {
            "name": "Pune",
            "country_code": "IN",
            "latitude": 18.51957,
            "longitude": 73.85535,
            "elevation_m": 554.0,
            "timezone": "Asia/Kolkata",
        },
    )
    tle_id = await ctx.save_artifact(
        "tle",
        "tle",
        {
            "name": "ISS (ZARYA)",
            "norad_id": 25544,
            "line1": ISS_L1,
            "line2": ISS_L2,
            "epoch_utc": "2026-12-18T19:17:20Z",
            "source": "celestrak",
        },
    )
    aos_future = (T0 + timedelta(minutes=20)).strftime("%Y-%m-%dT%H:%M:%SZ")
    pass_id = await ctx.save_artifact(
        "pass",
        "passes",
        {
            "location": {"name": "Pune", "timezone": "Asia/Kolkata"},
            "satellite": {"name": "ISS (ZARYA)", "norad_id": 25544},
            "passes": [
                {
                    "pass_id": "P1",
                    "aos_utc": aos_future,
                    "aos_local": "2026-12-19 15:50:00 IST",
                    "max_elevation_deg": 55.0,
                }
            ],
        },
    )

    # pass_countdown succeeds when fire_dt (T0 + 5m) > wall_clock (T0)
    out_cd = await registry.dispatch(
        "create_sky_alert",
        {
            "rule_type": "pass_countdown",
            "pass_artifact_id": pass_id,
            "pass_id": "P1",
            "lead_minutes": 15,
            "channel": "in_app",
        },
        ctx,
    )
    assert not out_cd.is_error
    assert out_cd.observation["fires_at_utc"] == (T0 + timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")

    # Delayed wall_clock (T0 + 6m) rejects T0 + 5m countdown even though now_utc is still T0
    ctx.wall_clock = lambda: T0 + timedelta(minutes=6)
    out_past = await registry.dispatch(
        "create_sky_alert",
        {
            "rule_type": "pass_countdown",
            "pass_artifact_id": pass_id,
            "pass_id": "P1",
            "lead_minutes": 15,
            "channel": "in_app",
        },
        ctx,
    )
    assert out_past.is_error and out_past.error_code == "VALIDATION_ERROR"

    # live_proximity succeeds with 7-day expiry
    out_prox = await registry.dispatch(
        "create_sky_alert",
        {
            "rule_type": "live_proximity",
            "location_id": geo_id,
            "tle_artifact_id": tle_id,
            "min_elevation_deg": 20.0,
            "channel": "in_app",
        },
        ctx,
    )
    assert not out_prox.is_error
    assert out_prox.observation["fires_at_utc"] is None
    assert out_prox.artifact_payload["expires_at"] is not None

    ctx2 = RunContext(
        run_id="run_test_2",
        db=ctx.db,
        http=ctx.http,
        settings=ctx.settings,
        now_utc=T0,
        wall_clock=lambda: T0,
    )
    out_kp2 = await registry.dispatch(
        "create_sky_alert",
        {"rule_type": "kp_threshold", "kp_threshold": 6.0, "channel": "in_app"},
        ctx2,
    )
    assert not out_kp2.is_error
    assert out_kp1.observation["alert_id"] != out_kp2.observation["alert_id"]

    rules = await ctx.db.list_alert_rules(active_only=True)
    assert len(rules) == 4


async def test_sqlite_duplicate_delivery_releases_write_transaction(tmp_path):
    db_path = tmp_path / "two_conn.db"
    db1 = Database(db_path)
    db2 = Database(db_path)
    await db1.connect()
    await db2.connect()
    try:
        assert await db1.claim_delivery(
            dedupe_key="alert_x:in_app:kp:2026-12-19T06:00:00",
            alert_id="alert_x",
            channel="in_app",
            message="Kp 5.0",
        )
        # Duplicate claim must return False AND release write transaction
        assert not await db1.claim_delivery(
            dedupe_key="alert_x:in_app:kp:2026-12-19T06:00:00",
            alert_id="alert_x",
            channel="in_app",
            message="Kp 5.0",
        )
        # Second connection writes immediately without locking/timeout
        assert await db2.claim_delivery(
            dedupe_key="alert_y:in_app:kp:2026-12-19T09:00:00",
            alert_id="alert_y",
            channel="in_app",
            message="Kp 5.3",
        )
    finally:
        await db1.close()
        await db2.close()


def test_security_ssrf_and_redaction():
    assert build_ntfy_url("skywatch-pune_01") == "https://ntfy.sh/skywatch-pune_01"
    with pytest.raises(ValueError):
        validate_ntfy_topic("https://evil.com/ssrf")
    with pytest.raises(ValueError):
        validate_ntfy_topic("../etc/passwd")

    valid_hook = "https://discord.com/api/webhooks/123456789/AbCdEf_123.xyz"
    assert validate_discord_webhook(valid_hook) == valid_hook
    with pytest.raises(ValueError):
        validate_discord_webhook("https://evil.com/api/webhooks/1/abc")
    with pytest.raises(ValueError):
        validate_discord_webhook("http://discord.com/api/webhooks/1/abc")

    redactor = SecretRedactor(
        api_key="AIzaSyFakeSecret123456789012345",
        discord_webhook_url=valid_hook,
        ntfy_topic="my-secret-topic",
    )
    sample = {
        "prompt": (
            f"key=AIzaSyFakeSecret123456789012345 hook={valid_hook} "
            "bare_token=AbCdEf_123.xyz topic=https://ntfy.sh/my-secret-topic"
        )
    }
    scrubbed = redactor.redact_obj(sample)["prompt"]
    assert "AIzaSyFake" not in scrubbed
    assert "AbCdEf_123.xyz" not in scrubbed
    assert "my-secret-topic" not in scrubbed
