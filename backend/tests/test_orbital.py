from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

import pytest
from sgp4.api import Satrec, jday

from app.orbital.engine import doppler_shift_hz, get_live_position, predict_passes
from app.orbital.solar import (
    datetime_to_jd,
    gmst_degrees,
    is_satellite_sunlit,
    observer_sun_altitude_deg,
    solar_ra_dec_deg,
)

# Frozen live ISS (ZARYA) TLE captured 2026-12-19
ISS_NAME = "ISS (ZARYA)"
ISS_L1 = "1 25544U 98067A   26352.80371411  .00003464  00000+0  68857-4 0  9997"
ISS_L2 = "2 25544  51.6317 106.3619 0006934 142.9268 217.2201 15.49917851600376"
T0 = datetime(2026, 12, 19, 10, 0, 0, tzinfo=timezone.utc)


def _independent_sgp4_altaz_rr(
    l1: str, l2: str, lat_deg: float, lon_deg: float, alt_m: float, dt: datetime
) -> tuple[float, float, float, float]:
    """Independent raw-sgp4 TEME -> ECEF -> ENU topocentric calculation (no Skyfield)."""
    sat = Satrec.twoline2rv(l1, l2)
    sec = dt.second + dt.microsecond / 1_000_000.0
    jd, fr = jday(dt.year, dt.month, dt.day, dt.hour, dt.minute, sec)
    e, r_teme, v_teme = sat.sgp4(jd, fr)
    assert e == 0, f"sgp4 error {e}"

    # Rotate TEME -> ECEF by +GMST
    theta = math.radians(gmst_degrees(jd + fr))
    ct, st = math.cos(theta), math.sin(theta)
    rx, ry, rz = r_teme
    vx, vy, vz = v_teme

    x_ecef = ct * rx + st * ry
    y_ecef = -st * rx + ct * ry
    z_ecef = rz

    # Velocity in rotating Earth frame: R_z(theta) @ v_teme - omega_earth x r_ecef
    omega = 7.2921150e-5  # rad/s
    vx_rot = ct * vx + st * vy
    vy_rot = -st * vx + ct * vy
    vz_rot = vz
    vx_ecef = vx_rot + omega * y_ecef
    vy_ecef = vy_rot - omega * x_ecef
    vz_ecef = vz_rot

    # WGS84 geodetic observer ECEF
    a = 6378.137
    f = 1.0 / 298.257223563
    e2 = f * (2.0 - f)
    phi = math.radians(lat_deg)
    lam = math.radians(lon_deg)
    sin_p, cos_p = math.sin(phi), math.cos(phi)
    sin_l, cos_l = math.sin(lam), math.cos(lam)
    n_val = a / math.sqrt(1.0 - e2 * sin_p * sin_p)
    h_km = alt_m / 1000.0
    ox = (n_val + h_km) * cos_p * cos_l
    oy = (n_val + h_km) * cos_p * sin_l
    oz = (n_val * (1.0 - e2) + h_km) * sin_p

    dx, dy, dz = x_ecef - ox, y_ecef - oy, z_ecef - oz
    dist = math.sqrt(dx * dx + dy * dy + dz * dz)

    # ENU basis
    e_val = -sin_l * dx + cos_l * dy
    n_enu = -sin_p * cos_l * dx - sin_p * sin_l * dy + cos_p * dz
    u_val = cos_p * cos_l * dx + cos_p * sin_l * dy + sin_p * dz

    alt_deg = math.degrees(math.asin(max(-1.0, min(1.0, u_val / dist))))
    az_deg = math.degrees(math.atan2(e_val, n_enu)) % 360.0
    rr_km_s = (dx * vx_ecef + dy * vy_ecef + dz * vz_ecef) / dist
    return alt_deg, az_deg, dist, rr_km_s


def _ang_diff_deg(a: float, b: float) -> float:
    return abs(((a - b + 180.0) % 360.0) - 180.0)


@pytest.mark.parametrize(
    "city,lat,lon,elev,tz",
    [
        ("Pune", 18.51957, 73.85535, 554.0, "Asia/Kolkata"),
        ("Santiago", -33.45, -70.67, 570.0, "America/Santiago"),
        ("London", 51.51, -0.13, 15.0, "Europe/London"),
    ],
)
def test_three_quadrant_independent_sgp4_crosscheck(city, lat, lon, elev, tz):
    res = predict_passes(
        name=ISS_NAME,
        line1=ISS_L1,
        line2=ISS_L2,
        lat=lat,
        lon=lon,
        elevation_m=elev,
        timezone_name=tz,
        start_utc=T0,
        hours_ahead=72,
        min_elevation_deg=15.0,
        downlink_mhz=145.800,
    )
    assert len(res["passes"]) >= 3, f"Expected passes for {city}"

    for p in res["passes"]:
        culm_dt = datetime.fromisoformat(p["culmination_utc"].replace("Z", "+00:00"))
        ca_dt = datetime.fromisoformat(p["closest_approach_utc"].replace("Z", "+00:00"))
        aos_dt = datetime.fromisoformat(p["aos_utc"].replace("Z", "+00:00"))
        los_dt = datetime.fromisoformat(p["los_utc"].replace("Z", "+00:00"))

        alt_c, az_c, _, rr_c = _independent_sgp4_altaz_rr(ISS_L1, ISS_L2, lat, lon, elev, culm_dt)
        alt_a, _, _, rr_a = _independent_sgp4_altaz_rr(ISS_L1, ISS_L2, lat, lon, elev, aos_dt)
        alt_l, _, _, rr_l = _independent_sgp4_altaz_rr(ISS_L1, ISS_L2, lat, lon, elev, los_dt)
        _, _, _, rr_ca = _independent_sgp4_altaz_rr(ISS_L1, ISS_L2, lat, lon, elev, ca_dt)

        # Max elevation within 0.15 deg, azimuth within 0.3 deg (away from zenith)
        assert abs(p["max_elevation_deg"] - alt_c) <= 0.15, f"{city} {p['pass_id']} el mismatch"
        if p["max_elevation_deg"] < 85.0:
            assert _ang_diff_deg(p["culmination_azimuth_deg"], az_c) <= 0.30

        # Independent ±5 s threshold-crossing bracket check on unclipped AOS/LOS
        if not p["clipped_start"]:
            alt_a_pre, _, _, _ = _independent_sgp4_altaz_rr(
                ISS_L1, ISS_L2, lat, lon, elev, aos_dt - timedelta(seconds=5)
            )
            alt_a_post, _, _, _ = _independent_sgp4_altaz_rr(
                ISS_L1, ISS_L2, lat, lon, elev, aos_dt + timedelta(seconds=5)
            )
            assert alt_a_pre < 15.0 < alt_a_post, f"{city} {p['pass_id']} AOS outside ±5 s"
        if not p["clipped_end"]:
            alt_l_pre, _, _, _ = _independent_sgp4_altaz_rr(
                ISS_L1, ISS_L2, lat, lon, elev, los_dt - timedelta(seconds=5)
            )
            alt_l_post, _, _, _ = _independent_sgp4_altaz_rr(
                ISS_L1, ISS_L2, lat, lon, elev, los_dt + timedelta(seconds=5)
            )
            assert alt_l_pre > 15.0 > alt_l_post, f"{city} {p['pass_id']} LOS outside ±5 s"

        # Doppler physics: positive before closest approach, negative after, zero crossing within ±1 s of closest_approach_utc
        if not (p["clipped_start"] or p["clipped_end"]):
            assert p["doppler"]["aos_hz"] > 0
            assert p["doppler"]["los_hz"] < 0
            assert abs(p["culmination_range_rate_km_s"]) < 0.10
            assert abs(p["closest_approach_range_rate_km_s"]) < 0.08
            _, _, _, rr_before = _independent_sgp4_altaz_rr(
                ISS_L1, ISS_L2, lat, lon, elev, ca_dt - timedelta(seconds=1)
            )
            _, _, _, rr_after = _independent_sgp4_altaz_rr(
                ISS_L1, ISS_L2, lat, lon, elev, ca_dt + timedelta(seconds=1)
            )
            assert rr_before < 0.0 < rr_after
            assert abs(rr_ca) < 0.08
            assert abs(rr_a - (p["doppler"]["aos_hz"] / (-145.8e6 / 299792.458))) < 0.05
            assert abs(rr_l - (p["doppler"]["los_hz"] / (-145.8e6 / 299792.458))) < 0.05


def test_live_position_iss_altitude_bounds():
    pos = get_live_position(ISS_NAME, ISS_L1, ISS_L2, T0)
    assert 300.0 <= pos["altitude_km"] <= 500.0
    assert 7.0 <= pos["speed_km_s"] <= 8.2


def test_tromso_iss_zero_passes_edge_case():
    res = predict_passes(
        name=ISS_NAME,
        line1=ISS_L1,
        line2=ISS_L2,
        lat=69.65,
        lon=18.96,
        elevation_m=10.0,
        timezone_name="Europe/Oslo",
        start_utc=T0,
        hours_ahead=72,
        min_elevation_deg=5.0,
    )
    assert res["passes"] == []
    assert res["always_visible"] is False


def test_clipped_pass_in_progress_at_t0():
    # Find the first pass over Pune, then start right in the middle of it
    base = predict_passes(
        name=ISS_NAME,
        line1=ISS_L1,
        line2=ISS_L2,
        lat=18.51957,
        lon=73.85535,
        elevation_m=554.0,
        timezone_name="Asia/Kolkata",
        start_utc=T0,
        hours_ahead=24,
        min_elevation_deg=15.0,
    )
    first = base["passes"][0]
    aos = datetime.fromisoformat(first["aos_utc"].replace("Z", "+00:00"))
    los = datetime.fromisoformat(first["los_utc"].replace("Z", "+00:00"))
    mid = aos + (los - aos) / 2

    clipped = predict_passes(
        name=ISS_NAME,
        line1=ISS_L1,
        line2=ISS_L2,
        lat=18.51957,
        lon=73.85535,
        elevation_m=554.0,
        timezone_name="Asia/Kolkata",
        start_utc=mid,
        hours_ahead=1,
        min_elevation_deg=15.0,
    )
    assert len(clipped["passes"]) >= 1
    assert clipped["passes"][0]["clipped_start"] is True
    assert clipped["passes"][0]["clipped_end"] is False

    # Also test clipped_end at t1 by ending right in the middle of the first pass
    start_before = mid - timedelta(hours=1)
    clipped_end = predict_passes(
        name=ISS_NAME,
        line1=ISS_L1,
        line2=ISS_L2,
        lat=18.51957,
        lon=73.85535,
        elevation_m=554.0,
        timezone_name="Asia/Kolkata",
        start_utc=start_before,
        hours_ahead=1,
        min_elevation_deg=15.0,
    )
    assert len(clipped_end["passes"]) >= 1
    assert clipped_end["passes"][-1]["clipped_start"] is False
    assert clipped_end["passes"][-1]["clipped_end"] is True


def test_geo_always_visible_satellite():
    # Synthetic geostationary TLE positioned near 74°E longitude (visible from Pune)
    # Using exact mean motion 1.0027 rev/day, 0° inclination
    geo_l1 = "1 99991U 26001A   26352.50000000  .00000000  00000-0  00000-0 0  9995"
    geo_l2 = "2 99991   0.0100   0.0000 0000100   0.0000 165.0000  1.00270000    15"
    # Check subpoint first so we place observer directly under it
    pos = get_live_position("SYNTH-GEO", geo_l1, geo_l2, T0)
    res = predict_passes(
        name="SYNTH-GEO",
        line1=geo_l1,
        line2=geo_l2,
        lat=0.0,
        lon=pos["longitude"],
        elevation_m=0.0,
        timezone_name="UTC",
        start_utc=T0,
        hours_ahead=6,
        min_elevation_deg=15.0,
    )
    assert res["always_visible"] is True
    assert len(res["passes"]) == 1
    assert res["passes"][0]["clipped_start"] is True
    assert res["passes"][0]["clipped_end"] is True
    assert res["passes"][0]["max_elevation_deg"] > 70.0


def test_meeus_example_25a_solar_position():
    # Meeus, Astronomical Algorithms (2nd ed.), Example 25.a:
    # 1992 October 13, 0h TD -> JD 2448908.5
    # Book apparent RA = 198.378178 deg, apparent Dec = -7.78387 deg
    dt = datetime(1992, 10, 13, 0, 0, 0, tzinfo=timezone.utc)
    assert abs(datetime_to_jd(dt) - 2448908.5) < 1e-9
    ra_deg, dec_deg = solar_ra_dec_deg(dt)
    assert abs(ra_deg - 198.378178) < 0.015
    assert abs(dec_deg - (-7.78387)) < 0.01


def test_observer_sun_altitude_day_vs_night():
    # Pune noon IST (~06:30 UTC) vs midnight IST (~18:30 UTC)
    noon = datetime(2026, 12, 19, 6, 30, 0, tzinfo=timezone.utc)
    midnight = datetime(2026, 12, 19, 18, 30, 0, tzinfo=timezone.utc)
    assert observer_sun_altitude_deg(18.52, 73.86, noon) > 40.0
    assert observer_sun_altitude_deg(18.52, 73.86, midnight) < -60.0


def test_shadow_transition_bisection_accuracy():
    # Verify across 72h over London/Pune that any detected shadow transition flips state within ±2 s
    res = predict_passes(
        name=ISS_NAME,
        line1=ISS_L1,
        line2=ISS_L2,
        lat=51.51,
        lon=-0.13,
        elevation_m=15.0,
        timezone_name="Europe/London",
        start_utc=T0,
        hours_ahead=72,
        min_elevation_deg=10.0,
    )
    transitions = [
        (p, tr)
        for p in res["passes"]
        for tr in p["shadow_transitions"]
    ]
    assert len(transitions) >= 1, "Expected at least one mid-pass shadow transition in 72 h"

    from skyfield.api import EarthSatellite, load
    from skyfield.framelib import true_equator_and_equinox_of_date

    ts = load.timescale(builtin=True)
    sat = EarthSatellite(ISS_L1, ISS_L2, ISS_NAME, ts)

    for _, tr in transitions[:3]:
        t_cross = datetime.fromisoformat(tr["time_utc"].replace("Z", "+00:00"))
        t_before = t_cross - timedelta(seconds=2)
        t_after = t_cross + timedelta(seconds=2)

        def _lit(d):
            sf = ts.utc(d.year, d.month, d.day, d.hour, d.minute, d.second)
            r = tuple(float(c) for c in sat.at(sf).frame_xyz(true_equator_and_equinox_of_date).km)
            return is_satellite_sunlit(r, d)

        assert _lit(t_before) != _lit(t_after)
        assert _lit(t_after) == (tr["state"] == "sunlit")


def test_doppler_sign_and_magnitude():
    # Approaching (-5 km/s) at 145.8 MHz -> ~ +2431.7 Hz
    df = doppler_shift_hz(145.8, -5.0)
    assert df > 2400.0 and df < 2460.0
    assert doppler_shift_hz(145.8, 0.0) == 0.0
    assert doppler_shift_hz(145.8, 5.0) < -2400.0
