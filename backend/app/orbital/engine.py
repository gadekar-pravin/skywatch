from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from skyfield.api import EarthSatellite, load, wgs84
from skyfield.framelib import true_equator_and_equinox_of_date

from app.orbital.solar import is_satellite_sunlit, observer_sun_altitude_deg

C_KM_S = 299792.458
_TIMESCALE = load.timescale(builtin=True)


def get_timescale():
    return _TIMESCALE


def build_satellite(name: str, line1: str, line2: str) -> EarthSatellite:
    return EarthSatellite(line1.strip(), line2.strip(), name.strip(), _TIMESCALE)


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _sf_time(dt: datetime):
    u = _to_utc(dt)
    return _TIMESCALE.utc(
        u.year, u.month, u.day, u.hour, u.minute, u.second + u.microsecond / 1_000_000.0
    )


def _round_sec(dt: datetime) -> datetime:
    return (dt + timedelta(microseconds=500_000)).replace(microsecond=0)


def _to_dt_utc(sf_t) -> datetime:
    return sf_t.utc_datetime().replace(tzinfo=timezone.utc)


def _format_local(dt_utc: datetime, tz_name: str) -> str:
    try:
        tz = ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        tz = timezone.utc
    return dt_utc.astimezone(tz).strftime("%Y-%m-%d %H:%M:%S %Z")


def _format_duration(seconds: float) -> str:
    total = max(0, int(round(seconds)))
    mins, secs = divmod(total, 60)
    if mins >= 60:
        hrs, mins = divmod(mins, 60)
        return f"{hrs}h {mins:02d}m {secs:02d}s"
    return f"{mins}m {secs:02d}s"


def doppler_shift_hz(downlink_mhz: float, range_rate_km_s: float) -> float:
    """First-order RF Doppler shift in Hz (approaching range_rate < 0 -> positive shift)."""
    return -(downlink_mhz * 1_000_000.0) * (range_rate_km_s / C_KM_S)


def get_live_position(
    name: str, line1: str, line2: str, dt_utc: datetime | None = None
) -> dict[str, Any]:
    """Propagate current satellite subpoint, altitude, and speed from cached TLE."""
    now = _to_utc(dt_utc or datetime.now(timezone.utc))
    sat = build_satellite(name, line1, line2)
    t = _sf_time(now)
    geo = sat.at(t)
    sp = wgs84.subpoint_of(geo)
    vx, vy, vz = geo.velocity.km_per_s
    r_tod = tuple(float(c) for c in geo.frame_xyz(true_equator_and_equinox_of_date).km)
    return {
        "name": name,
        "timestamp_utc": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "latitude": round(float(sp.latitude.degrees), 4),
        "longitude": round(float(sp.longitude.degrees), 4),
        "altitude_km": round(float(wgs84.height_of(geo).km), 2),
        "speed_km_s": round(math.sqrt(vx * vx + vy * vy + vz * vz), 3),
        "sunlit": is_satellite_sunlit(r_tod, now),
    }


def _sat_sunlit_at(sat: EarthSatellite, dt_utc: datetime) -> bool:
    t = _sf_time(dt_utc)
    r_tod = tuple(float(c) for c in sat.at(t).frame_xyz(true_equator_and_equinox_of_date).km)
    return is_satellite_sunlit(r_tod, dt_utc)


def _bisect_shadow_crossing(
    sat: EarthSatellite, t_a: datetime, state_a: bool, t_b: datetime, tol_s: float = 1.0
) -> datetime:
    lo = t_a
    hi = t_b
    while (hi - lo).total_seconds() > tol_s:
        mid = lo + (hi - lo) / 2
        if _sat_sunlit_at(sat, mid) == state_a:
            lo = mid
        else:
            hi = mid
    return lo + (hi - lo) / 2


def _refine_min_range(
    sat: EarthSatellite, obs, t_start: datetime, t_end: datetime, tol_s: float = 0.5
) -> datetime:
    """Golden-section search for minimum range (closest approach / Doppler 0 Hz)."""
    phi = (math.sqrt(5.0) - 1.0) / 2.0
    lo = 0.0
    hi = max(0.0, (t_end - t_start).total_seconds())
    if hi <= tol_s:
        return t_start

    def dist_at(sec: float) -> float:
        t = _sf_time(t_start + timedelta(seconds=sec))
        _, _, dist = (sat - obs).at(t).altaz()
        return float(dist.km)

    c = hi - phi * (hi - lo)
    d = lo + phi * (hi - lo)
    fc = dist_at(c)
    fd = dist_at(d)
    while (hi - lo) > tol_s:
        if fc < fd:
            hi, d, fd = d, c, fc
            c = hi - phi * (hi - lo)
            fc = dist_at(c)
        else:
            lo, c, fc = c, d, fd
            d = lo + phi * (hi - lo)
            fd = dist_at(d)
    return t_start + timedelta(seconds=(lo + hi) / 2.0)


def _refine_max_elevation(
    sat: EarthSatellite, obs, t_start: datetime, t_end: datetime, tol_s: float = 0.5
) -> datetime:
    """Golden-section search for maximum elevation (culmination) on clipped passes."""
    phi = (math.sqrt(5.0) - 1.0) / 2.0
    lo = 0.0
    hi = max(0.0, (t_end - t_start).total_seconds())
    if hi <= tol_s:
        return t_start

    def alt_at(sec: float) -> float:
        t = _sf_time(t_start + timedelta(seconds=sec))
        alt, _, _ = (sat - obs).at(t).altaz()
        return float(alt.degrees)

    c = hi - phi * (hi - lo)
    d = lo + phi * (hi - lo)
    fc = alt_at(c)
    fd = alt_at(d)
    while (hi - lo) > tol_s:
        if fc > fd:
            hi, d, fd = d, c, fc
            c = hi - phi * (hi - lo)
            fc = alt_at(c)
        else:
            lo, c, fc = c, d, fd
            d = lo + phi * (hi - lo)
            fd = alt_at(d)
    return t_start + timedelta(seconds=(lo + hi) / 2.0)


def _point_metrics(
    sat: EarthSatellite, obs, dt_utc: datetime, downlink_mhz: float | None
) -> dict[str, Any]:
    t = _sf_time(dt_utc)
    geo = sat.at(t)
    diff = (sat - obs).at(t)
    alt, az, dist = diff.altaz()
    _, _, _, _, _, range_rate = diff.frame_latlon_and_rates(obs)
    rr_km_s = float(range_rate.km_per_s)
    sp = wgs84.subpoint_of(geo)
    r_tod = tuple(float(c) for c in geo.frame_xyz(true_equator_and_equinox_of_date).km)
    sunlit = is_satellite_sunlit(r_tod, dt_utc)
    rec: dict[str, Any] = {
        "time_utc": dt_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "elevation_deg": round(float(alt.degrees), 2),
        "azimuth_deg": round(float(az.degrees), 2),
        "range_km": round(float(dist.km), 2),
        "range_rate_km_s": round(rr_km_s, 4),
        "lat": round(float(sp.latitude.degrees), 4),
        "lon": round(float(sp.longitude.degrees), 4),
        "sunlit": sunlit,
    }
    if downlink_mhz is not None:
        rec["doppler_hz"] = round(doppler_shift_hz(downlink_mhz, rr_km_s), 2)
    return rec


def predict_passes(
    *,
    name: str,
    line1: str,
    line2: str,
    lat: float,
    lon: float,
    elevation_m: float = 0.0,
    timezone_name: str = "UTC",
    start_utc: datetime | None = None,
    hours_ahead: int = 72,
    min_elevation_deg: float = 15.0,
    downlink_mhz: float | None = None,
    sample_points: int = 31,
) -> dict[str, Any]:
    """Predict all satellite passes above min_elevation_deg in [start_utc, start_utc + hours_ahead]."""
    t0_dt = _to_utc(start_utc or datetime.now(timezone.utc))
    t1_dt = t0_dt + timedelta(hours=hours_ahead)
    t0 = _sf_time(t0_dt)
    t1 = _sf_time(t1_dt)

    sat = build_satellite(name, line1, line2)
    obs = wgs84.latlon(lat, lon, elevation_m=elevation_m)
    t_events, events = sat.find_events(obs, t0, t1, altitude_degrees=min_elevation_deg)

    raw_windows: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None

    for sf_t, ev in zip(t_events, events):
        dt_ev = _to_dt_utc(sf_t)
        ev_int = int(ev)
        if ev_int == 0:  # rise
            if current is not None and current["los"] is not None:
                raw_windows.append(current)
            current = {
                "aos": dt_ev,
                "culm": None,
                "los": None,
                "clipped_start": False,
                "clipped_end": False,
            }
        elif ev_int == 1:  # culmination
            if current is None:
                current = {
                    "aos": t0_dt,
                    "culm": dt_ev,
                    "los": None,
                    "clipped_start": True,
                    "clipped_end": False,
                }
            else:
                current["culm"] = dt_ev
        elif ev_int == 2:  # set
            if current is None:
                current = {
                    "aos": t0_dt,
                    "culm": None,
                    "los": dt_ev,
                    "clipped_start": True,
                    "clipped_end": False,
                }
            else:
                current["los"] = dt_ev
            raw_windows.append(current)
            current = None

    if current is not None:
        current["los"] = t1_dt
        current["clipped_end"] = True
        raw_windows.append(current)

    # Handle GEO / always-above-threshold orbits: either 0 events while above threshold,
    # or culmination-only event(s) with no rise (0) and no set (2) crossings.
    has_rise_or_set = any(int(ev) in (0, 2) for ev in events)
    always_visible = False
    if not raw_windows:
        alt0, _, _ = (sat - obs).at(t0).altaz()
        if float(alt0.degrees) >= min_elevation_deg:
            always_visible = True
            raw_windows.append(
                {
                    "aos": t0_dt,
                    "culm": None,
                    "los": t1_dt,
                    "clipped_start": True,
                    "clipped_end": True,
                }
            )
    elif not has_rise_or_set and len(raw_windows) == 1:
        always_visible = True
        raw_windows[0]["culm"] = None

    passes: list[dict[str, Any]] = []
    for idx, win in enumerate(raw_windows, start=1):
        aos_dt: datetime = _round_sec(win["aos"])
        los_dt: datetime = _round_sec(win["los"])
        duration_s = max(0.0, (los_dt - aos_dt).total_seconds())
        culm_dt: datetime = _round_sec(
            win["culm"]
            if win["culm"] is not None
            else _refine_max_elevation(sat, obs, aos_dt, los_dt)
        )
        ca_dt = _round_sec(_refine_min_range(sat, obs, aos_dt, los_dt))

        # Sample trajectory across pass; bound shadow step <= 5 min on long/GEO windows
        if duration_s > 3600.0:
            n_shadow = min(1440, max(sample_points, int(math.ceil(duration_s / 300.0)) + 1))
        else:
            n_shadow = max(3, sample_points)
        n = max(3, sample_points)
        samples: list[dict[str, Any]] = []
        for i in range(n):
            frac = i / (n - 1)
            dt_s = aos_dt + timedelta(seconds=duration_s * frac)
            samples.append(_point_metrics(sat, obs, dt_s, downlink_mhz))

        # Bisect shadow transitions to ±1 s and integrate sunlit duration
        shadow_dts = [
            aos_dt + timedelta(seconds=duration_s * (i / (n_shadow - 1)))
            for i in range(n_shadow)
        ]
        shadow_states = (
            [s["sunlit"] for s in samples]
            if n_shadow == n
            else [_sat_sunlit_at(sat, d) for d in shadow_dts]
        )
        shadow_transitions: list[dict[str, str]] = []
        sunlit_seconds = 0.0
        for i in range(len(shadow_states) - 1):
            s_a = shadow_states[i]
            s_b = shadow_states[i + 1]
            dt_a = shadow_dts[i]
            dt_b = shadow_dts[i + 1]
            seg_s = (dt_b - dt_a).total_seconds()
            if s_a == s_b:
                if s_a:
                    sunlit_seconds += seg_s
            else:
                cross_dt = _bisect_shadow_crossing(sat, dt_a, s_a, dt_b, tol_s=1.0)
                shadow_transitions.append(
                    {
                        "time_utc": cross_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
                        "state": "sunlit" if s_b else "eclipsed",
                    }
                )
                if s_a:
                    sunlit_seconds += (cross_dt - dt_a).total_seconds()
                else:
                    sunlit_seconds += (dt_b - cross_dt).total_seconds()

        sunlit_fraction = round(sunlit_seconds / duration_s, 3) if duration_s > 0 else (1.0 if samples[0]["sunlit"] else 0.0)

        aos_m = samples[0]
        los_m = samples[-1]
        culm_m = _point_metrics(sat, obs, culm_dt, downlink_mhz)
        ca_m = _point_metrics(sat, obs, ca_dt, downlink_mhz)
        sun_alt_culm = round(observer_sun_altitude_deg(lat, lon, culm_dt), 2)

        pass_entry: dict[str, Any] = {
            "pass_id": f"P{idx}",
            "aos_utc": aos_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "culmination_utc": culm_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "closest_approach_utc": ca_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "los_utc": los_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "aos_local": _format_local(aos_dt, timezone_name),
            "culmination_local": _format_local(culm_dt, timezone_name),
            "los_local": _format_local(los_dt, timezone_name),
            "duration_seconds": round(duration_s, 1),
            "duration_text": _format_duration(duration_s),
            "max_elevation_deg": culm_m["elevation_deg"],
            "aos_azimuth_deg": aos_m["azimuth_deg"],
            "culmination_azimuth_deg": culm_m["azimuth_deg"],
            "los_azimuth_deg": los_m["azimuth_deg"],
            "min_range_km": ca_m["range_km"],
            "culmination_range_rate_km_s": culm_m["range_rate_km_s"],
            "closest_approach_range_rate_km_s": ca_m["range_rate_km_s"],
            "observer_sun_alt_deg": sun_alt_culm,
            "sunlit_fraction": sunlit_fraction,
            "sunlit_seconds": round(sunlit_seconds, 1),
            "shadow_transitions": shadow_transitions,
            "clipped_start": win["clipped_start"],
            "clipped_end": win["clipped_end"],
            "always_visible": always_visible,
            "sky_samples": [
                {
                    "time_utc": s["time_utc"],
                    "azimuth_deg": s["azimuth_deg"],
                    "elevation_deg": s["elevation_deg"],
                    "sunlit": s["sunlit"],
                }
                for s in samples
            ],
            "ground_track": [
                {"lat": s["lat"], "lon": s["lon"], "time_utc": s["time_utc"]}
                for s in samples
            ],
        }
        if downlink_mhz is not None:
            pass_entry["downlink_mhz"] = downlink_mhz
            pass_entry["doppler"] = {
                "aos_hz": aos_m["doppler_hz"],
                "culmination_hz": culm_m["doppler_hz"],
                "closest_approach_hz": ca_m["doppler_hz"],
                "los_hz": los_m["doppler_hz"],
                "curve": [
                    {"time_utc": s["time_utc"], "doppler_hz": s["doppler_hz"]}
                    for s in samples
                ],
            }
        passes.append(pass_entry)

    # Generate a 95-minute context orbit ground track around start_utc for the globe
    orbit_track = []
    for step_min in range(-45, 51, 2):
        dt_g = t0_dt + timedelta(minutes=step_min)
        sp = wgs84.subpoint_of(sat.at(_sf_time(dt_g)))
        orbit_track.append(
            {
                "time_utc": dt_g.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "lat": round(float(sp.latitude.degrees), 3),
                "lon": round(float(sp.longitude.degrees), 3),
            }
        )

    return {
        "window_start_utc": t0_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "window_end_utc": t1_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "hours_ahead": hours_ahead,
        "min_elevation_deg": min_elevation_deg,
        "always_visible": always_visible,
        "passes": passes,
        "context_orbit_track": orbit_track,
    }
