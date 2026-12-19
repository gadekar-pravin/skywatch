from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Literal
import uuid
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.security import validate_discord_webhook, validate_ntfy_topic
from app.tools.common import RunContext, ToolOutput, make_error


class CreateAlertArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    rule_type: Literal["pass_countdown", "live_proximity", "kp_threshold"] = Field(
        ..., description="Type of monitoring rule."
    )
    channel: Literal["in_app", "ntfy", "discord"] = Field(
        default="in_app",
        description="Delivery channel enum only; destinations are configured server-side.",
    )
    pass_artifact_id: str | None = Field(
        default=None, description="Required for pass_countdown (e.g. 'pass_1')."
    )
    pass_id: str | None = Field(
        default=None, description="Required for pass_countdown (e.g. 'P1')."
    )
    lead_minutes: int | None = Field(
        default=None, ge=1, le=120, description="Minutes before AOS for pass_countdown (1-120)."
    )
    location_id: str | None = Field(
        default=None, description="Required for live_proximity (e.g. 'geo_1')."
    )
    tle_artifact_id: str | None = Field(
        default=None, description="Required for live_proximity (e.g. 'tle_1')."
    )
    min_elevation_deg: float | None = Field(
        default=None,
        ge=5.0,
        le=80.0,
        description="Elevation threshold in degrees for live_proximity (5-80).",
    )
    kp_threshold: float | None = Field(
        default=None,
        ge=1.0,
        le=9.0,
        description="Planetary Kp index threshold for kp_threshold (1.0-9.0).",
    )

    @model_validator(mode="after")
    def validate_by_rule_type(self) -> "CreateAlertArgs":
        if self.rule_type == "pass_countdown":
            missing = [
                f
                for f in ("pass_artifact_id", "pass_id", "lead_minutes")
                if getattr(self, f) is None
            ]
            if missing:
                raise ValueError(
                    f"rule_type='pass_countdown' requires {missing} "
                    "(units: lead_minutes in 1-120 minutes)."
                )
        elif self.rule_type == "live_proximity":
            missing = [
                f
                for f in ("location_id", "tle_artifact_id", "min_elevation_deg")
                if getattr(self, f) is None
            ]
            if missing:
                raise ValueError(
                    f"rule_type='live_proximity' requires {missing} "
                    "(units: min_elevation_deg in 5-80 degrees)."
                )
        elif self.rule_type == "kp_threshold":
            if self.kp_threshold is None:
                raise ValueError(
                    "rule_type='kp_threshold' requires ['kp_threshold'] "
                    "(units: Kp index in 1.0-9.0)."
                )
        return self


async def _check_channel_configured(channel: str, ctx: RunContext) -> ToolOutput | None:
    if channel == "in_app":
        return None
    if channel == "ntfy":
        topic = await ctx.db.get_setting("ntfy_topic") or ctx.settings.ntfy_topic
        if not topic or not topic.strip():
            return make_error(
                "VALIDATION_ERROR",
                "Channel 'ntfy' is not configured yet.",
                (
                    "Ask the user to set an ntfy.sh topic slug in the Alerts panel (or NTFY_TOPIC in .env), "
                    "or re-call create_sky_alert with channel='in_app' and inform the user."
                ),
                recovery_action={
                    "tool": "create_sky_alert",
                    "details": "Retry with channel='in_app' and notify the user that ntfy is not configured.",
                },
            )
        try:
            validate_ntfy_topic(topic)
        except ValueError as exc:
            return make_error(
                "VALIDATION_ERROR",
                f"Configured ntfy topic is invalid: {exc}",
                "Re-call with channel='in_app' or ask the user to fix the ntfy topic slug in Settings.",
            )
        return None

    if channel == "discord":
        webhook = ctx.settings.discord_webhook_url
        if not webhook or not webhook.strip():
            return make_error(
                "VALIDATION_ERROR",
                "Channel 'discord' is not configured (DISCORD_WEBHOOK_URL is empty in .env).",
                "Re-call create_sky_alert with channel='in_app' and tell the user Discord is not set in .env.",
                recovery_action={
                    "tool": "create_sky_alert",
                    "details": "Retry with channel='in_app'.",
                },
            )
        try:
            validate_discord_webhook(webhook)
        except ValueError as exc:
            return make_error(
                "VALIDATION_ERROR",
                f"Configured DISCORD_WEBHOOK_URL is invalid: {exc}",
                "Re-call with channel='in_app' or fix DISCORD_WEBHOOK_URL in .env.",
            )
        return None
    return None


def _fmt_local(dt_utc: datetime, tz_name: str) -> str:
    try:
        tz = ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        tz = timezone.utc
    return dt_utc.astimezone(tz).strftime("%Y-%m-%d %H:%M:%S %Z")


async def create_sky_alert(args: CreateAlertArgs, ctx: RunContext) -> ToolOutput:
    ch_err = await _check_channel_configured(args.channel, ctx)
    if ch_err is not None:
        return ch_err

    alert_id = f"alert_{uuid.uuid4().hex[:8]}"
    current_utc = ctx.current_time_utc()
    fires_at_utc: str | None = None
    fires_at_local: str | None = None
    expires_at: str | None = None
    dedupe_key: str
    config: dict[str, Any]

    if args.rule_type == "pass_countdown":
        pass_art = ctx.get_artifact(str(args.pass_artifact_id), expected_kind="passes")
        if pass_art is None:
            return make_error(
                "ARTIFACT_NOT_FOUND",
                f"Unknown pass_artifact_id '{args.pass_artifact_id}'.",
                "Use a valid pass artifact ID from predict_satellite_passes.",
                extra={"valid_pass_ids": ctx.list_artifact_ids("passes")},
            )
        pass_match = next(
            (p for p in pass_art["passes"] if p["pass_id"] == args.pass_id), None
        )
        if pass_match is None:
            return make_error(
                "VALIDATION_ERROR",
                f"Unknown pass_id '{args.pass_id}' in '{args.pass_artifact_id}'.",
                "Pick one of the valid pass_id values from predict_satellite_passes.",
                extra={"valid_pass_ids": [p["pass_id"] for p in pass_art["passes"]]},
            )
        aos_dt = datetime.fromisoformat(pass_match["aos_utc"].replace("Z", "+00:00"))
        fire_dt = aos_dt - timedelta(minutes=int(args.lead_minutes))
        if fire_dt <= current_utc:
            return make_error(
                "VALIDATION_ERROR",
                (
                    f"Countdown fire time ({fire_dt.strftime('%Y-%m-%dT%H:%M:%SZ')}) "
                    f"for {args.pass_id} is already in the past."
                ),
                "Pick a later pass or reduce lead_minutes.",
            )
        tz_name = str(pass_art["location"].get("timezone", "UTC"))
        fires_at_utc = fire_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        fires_at_local = _fmt_local(fire_dt, tz_name)
        expires_at = pass_match["aos_utc"]
        dedupe_key = f"{alert_id}:{args.channel}:countdown:{pass_match['aos_utc']}"
        config = {
            "pass_id": pass_match["pass_id"],
            "satellite_name": pass_art["satellite"]["name"],
            "norad_id": pass_art["satellite"]["norad_id"],
            "location_name": pass_art["location"]["name"],
            "timezone": tz_name,
            "aos_utc": pass_match["aos_utc"],
            "aos_local": pass_match["aos_local"],
            "max_elevation_deg": pass_match["max_elevation_deg"],
            "lead_minutes": int(args.lead_minutes),
            "fires_at_utc": fires_at_utc,
            "fires_at_local": fires_at_local,
        }
        summary = (
            f"{alert_id} armed · {pass_art['satellite']['name']} {args.pass_id} "
            f"T-{args.lead_minutes}m ({fires_at_local}) via {args.channel}"
        )

    elif args.rule_type == "live_proximity":
        loc = ctx.get_artifact(str(args.location_id), expected_kind="location")
        if loc is None:
            return make_error(
                "ARTIFACT_NOT_FOUND",
                f"Unknown location_id '{args.location_id}'.",
                "Use a valid location artifact ID.",
                extra={"valid_location_ids": ctx.list_artifact_ids("location")},
            )
        tle = ctx.get_artifact(str(args.tle_artifact_id), expected_kind="tle")
        if tle is None:
            return make_error(
                "ARTIFACT_NOT_FOUND",
                f"Unknown tle_artifact_id '{args.tle_artifact_id}'.",
                "Use a valid TLE artifact ID.",
                extra={"valid_tle_ids": ctx.list_artifact_ids("tle")},
            )
        expires_at = (current_utc + timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
        dedupe_key = f"{alert_id}:{args.channel}:prox:<rise_utc_min>"
        config = {
            "satellite_name": tle["name"],
            "norad_id": tle["norad_id"],
            "line1": tle["line1"],
            "line2": tle["line2"],
            "location_name": loc["name"],
            "latitude": loc["latitude"],
            "longitude": loc["longitude"],
            "elevation_m": loc["elevation_m"],
            "timezone": loc["timezone"],
            "min_elevation_deg": float(args.min_elevation_deg),
        }
        summary = (
            f"{alert_id} armed · {tle['name']} ≥ {args.min_elevation_deg:g}° "
            f"over {loc['name']} via {args.channel} (expires in 7d)"
        )

    else:  # kp_threshold
        dedupe_key = f"{alert_id}:{args.channel}:kp:<time_tag>"
        config = {"kp_threshold": float(args.kp_threshold)}
        summary = f"{alert_id} armed · NOAA Kp ≥ {args.kp_threshold:g} via {args.channel}"

    await ctx.db.insert_alert_rule(
        alert_id=alert_id,
        rule_type=args.rule_type,
        channel=args.channel,
        config=config,
        expires_at=expires_at,
    )
    artifact_id = ctx.next_artifact_id("alert")
    payload = {
        "alert_id": alert_id,
        "rule_type": args.rule_type,
        "channel": args.channel,
        "fires_at_utc": fires_at_utc,
        "fires_at_local": fires_at_local,
        "expires_at": expires_at,
        "dedupe_key": dedupe_key,
        "config": config,
    }
    # Persist as run artifact using short run-scoped artifact_id (e.g. alert_1)
    ctx.artifacts[artifact_id] = ("alert", payload)
    await ctx.db.save_artifact(ctx.run_id, artifact_id, "alert", payload)

    obs = {
        "status": "ok",
        "alert_artifact_id": artifact_id,
        "alert_id": alert_id,
        "rule_type": args.rule_type,
        "channel": args.channel,
        "fires_at_utc": fires_at_utc,
        "fires_at_local": fires_at_local,
        "dedupe_key": dedupe_key,
    }
    return ToolOutput(
        observation=obs,
        summary=summary,
        artifact_id=artifact_id,
        artifact_kind="alert",
        artifact_payload=payload,
    )
