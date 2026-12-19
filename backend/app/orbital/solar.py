from __future__ import annotations

import math
from datetime import datetime, timezone

R_EARTH_KM = 6378.137


def datetime_to_jd(dt: datetime) -> float:
    """Convert a timezone-aware UTC datetime to Julian Date."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)

    year = dt.year
    month = dt.month
    day_fraction = (
        dt.day
        + (dt.hour + (dt.minute + (dt.second + dt.microsecond / 1_000_000.0) / 60.0) / 60.0) / 24.0
    )
    if month <= 2:
        year -= 1
        month += 12
    a = year // 100
    b = 2 - a + (a // 4)
    return int(365.25 * (year + 4716)) + int(30.6001 * (month + 1)) + day_fraction + b - 1524.5


def gmst_degrees(jd: float) -> float:
    """Greenwich Mean Sidereal Time in degrees (Meeus, eq. 12.4)."""
    t = (jd - 2451545.0) / 36525.0
    theta = (
        280.46061837
        + 360.98564736629 * (jd - 2451545.0)
        + 0.000387933 * t * t
        - (t * t * t) / 38710000.0
    )
    return theta % 360.0


def solar_ra_dec_deg(dt: datetime) -> tuple[float, float]:
    """Low-precision apparent solar right ascension and declination in degrees (~0.01°).

    Uses Meeus, Astronomical Algorithms (2nd ed.), Chapter 25, in the true equator
    and equinox of date frame.
    """
    jd = datetime_to_jd(dt)
    t = (jd - 2451545.0) / 36525.0

    # Geometric mean longitude & mean anomaly (degrees)
    l0 = (280.46646 + 36000.76983 * t + 0.0003032 * t * t) % 360.0
    m_deg = (357.52911 + 35999.05029 * t - 0.0001537 * t * t) % 360.0
    m_rad = math.radians(m_deg)

    # Equation of center
    c_deg = (
        (1.914602 - 0.004817 * t - 0.000014 * t * t) * math.sin(m_rad)
        + (0.019993 - 0.000101 * t) * math.sin(2.0 * m_rad)
        + 0.000289 * math.sin(3.0 * m_rad)
    )
    true_long = l0 + c_deg

    # Apparent longitude & corrected obliquity (true equator & equinox of date)
    omega_rad = math.radians(125.04 - 1934.136 * t)
    app_long_rad = math.radians(true_long - 0.00569 - 0.00478 * math.sin(omega_rad))

    eps0_deg = (
        23.0
        + (
            26.0
            + (21.448 - t * (46.8150 + t * (0.00059 - 0.001813 * t))) / 60.0
        )
        / 60.0
    )
    eps_rad = math.radians(eps0_deg + 0.00256 * math.cos(omega_rad))

    sin_l = math.sin(app_long_rad)
    cos_l = math.cos(app_long_rad)
    ra_deg = math.degrees(math.atan2(math.cos(eps_rad) * sin_l, cos_l)) % 360.0
    dec_deg = math.degrees(math.asin(max(-1.0, min(1.0, math.sin(eps_rad) * sin_l))))
    return ra_deg, dec_deg


def solar_unit_vector_tod(dt: datetime) -> tuple[float, float, float]:
    """Unit vector pointing toward the Sun in the true equator and equinox of date frame."""
    ra_deg, dec_deg = solar_ra_dec_deg(dt)
    ra = math.radians(ra_deg)
    dec = math.radians(dec_deg)
    cos_dec = math.cos(dec)
    return (cos_dec * math.cos(ra), cos_dec * math.sin(ra), math.sin(dec))


def observer_sun_altitude_deg(lat_deg: float, lon_deg: float, dt: datetime) -> float:
    """Geometric altitude of the Sun above the observer's horizon in degrees."""
    jd = datetime_to_jd(dt)
    ra_deg, dec_deg = solar_ra_dec_deg(dt)
    lst_deg = (gmst_degrees(jd) + lon_deg) % 360.0
    ha_rad = math.radians(lst_deg - ra_deg)
    lat_rad = math.radians(lat_deg)
    dec_rad = math.radians(dec_deg)
    sin_alt = (
        math.sin(lat_rad) * math.sin(dec_rad)
        + math.cos(lat_rad) * math.cos(dec_rad) * math.cos(ha_rad)
    )
    return math.degrees(math.asin(max(-1.0, min(1.0, sin_alt))))


def is_satellite_sunlit(r_sat_tod_km: tuple[float, float, float], dt: datetime) -> bool:
    """Cylindrical Earth-shadow test using matching true-equator-of-date vectors."""
    ux, uy, uz = solar_unit_vector_tod(dt)
    rx, ry, rz = r_sat_tod_km
    proj = rx * ux + ry * uy + rz * uz
    if proj >= 0.0:
        return True
    r2 = rx * rx + ry * ry + rz * rz
    perp2 = max(0.0, r2 - proj * proj)
    return perp2 >= (R_EARTH_KM * R_EARTH_KM)
