from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from skyfield.api import wgs84

from app.config import Settings
from app.db import Database, utc_now_iso
from app.orbital.engine import build_satellite, get_live_position, get_timescale
from app.security import SecretRedactor, build_ntfy_url, validate_discord_webhook
from app.tools.weather import fetch_latest_kp

logger = logging.getLogger(__name__)


class BackgroundWatcher:
    """Evaluates persisted alert rules, streams 1 Hz tracked satellite positions, and dispatches pushes."""

    def __init__(
        self,
        *,
        db: Database,
        http: httpx.AsyncClient,
        settings: Settings,
        redactor: SecretRedactor,
    ) -> None:
        self.db = db
        self.http = http
        self.settings = settings
        self.redactor = redactor

        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
        self._tasks: list[asyncio.Task[Any]] = []
        self._running = False
        self._tracked_tle: dict[str, Any] | None = self._load_default_iss_tle()
        self._latest_kp: dict[str, Any] | None = None
        # Cache precomputed rise times per live_proximity alert_id: (computed_at, [rise_dt, ...])
        self._prox_rises_cache: dict[str, tuple[datetime, list[datetime]]] = {}

    def _load_default_iss_tle(self) -> dict[str, Any] | None:
        path = self.settings.fallback_tles_path
        if not path.exists():
            return None
        try:
            snap = json.loads(path.read_text(encoding="utf-8"))
            iss = snap.get("satellites", {}).get("25544")
            if iss:
                return {
                    "name": iss["name"],
                    "norad_id": int(iss["norad_id"]),
                    "line1": iss["line1"],
                    "line2": iss["line2"],
                    "epoch_utc": iss["epoch_utc"],
                }
        except Exception:
            return None
        return None

    def set_tracked_satellite(self, tle_payload: dict[str, Any]) -> None:
        if all(k in tle_payload for k in ("name", "line1", "line2")):
            self._tracked_tle = {
                "name": tle_payload["name"],
                "norad_id": tle_payload.get("norad_id"),
                "line1": tle_payload["line1"],
                "line2": tle_payload["line2"],
                "epoch_utc": tle_payload.get("epoch_utc"),
            }

    @property
    def latest_kp(self) -> dict[str, Any] | None:
        return self._latest_kp

    def subscribe(self) -> tuple[asyncio.Queue[dict[str, Any]], Callable[[], None]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=100)
        self._subscribers.add(q)

        def _unsub() -> None:
            self._subscribers.discard(q)

        return q, _unsub

    def _broadcast(self, event_type: str, payload: dict[str, Any]) -> None:
        msg = {
            "type": event_type,
            "ts": utc_now_iso(),
            "payload": self.redactor.redact_obj(payload),
        }
        for q in list(self._subscribers):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                pass

    async def start(self) -> None:
        if self._running:
            return
        self._running = True
        self._tasks = [
            asyncio.create_task(self._position_loop(), name="skywatch-pos-1hz"),
            asyncio.create_task(self._rules_loop(), name="skywatch-rules-5s"),
            asyncio.create_task(self._kp_loop(), name="skywatch-kp-15m"),
        ]

    async def stop(self) -> None:
        self._running = False
        for t in self._tasks:
            t.cancel()
        if self._tasks:
            await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks.clear()

    def _tracked_position(self) -> dict[str, Any] | None:
        """Current position of the tracked satellite, with the TLE epoch so the
        UI can show how old the orbit data behind it is."""
        tle = self._tracked_tle
        if tle is None:
            return None
        pos = get_live_position(tle["name"], tle["line1"], tle["line2"])
        pos["norad_id"] = tle.get("norad_id")
        pos["tle_epoch_utc"] = tle.get("epoch_utc")
        return pos

    async def _position_loop(self) -> None:
        while self._running:
            try:
                if self._tracked_tle is not None and self._subscribers:
                    pos = await asyncio.to_thread(self._tracked_position)
                    if pos is not None:
                        self._broadcast("sat_position", pos)
            except asyncio.CancelledError:
                raise
            except Exception:
                pass
            await asyncio.sleep(1.0)

    async def _rules_loop(self) -> None:
        while self._running:
            try:
                await self.evaluate_rules_once()
            except asyncio.CancelledError:
                raise
            except Exception:
                pass
            await asyncio.sleep(5.0)

    async def _kp_loop(self) -> None:
        while self._running:
            try:
                kp = await fetch_latest_kp(self.db, self.http)
                if kp is not None:
                    self._latest_kp = kp
                    self._broadcast("kp_update", kp)
            except asyncio.CancelledError:
                raise
            except Exception:
                pass
            await asyncio.sleep(900.0)

    async def _deliver_external(self, channel: str, title: str, message: str) -> bool:
        """Send outbound push via httpx with follow_redirects=False and 5s timeout."""
        if channel == "in_app":
            return True
        if channel == "ntfy":
            topic = await self.db.resolve_ntfy_topic(self.settings.ntfy_topic)
            if not topic:
                return False
            url = build_ntfy_url(topic)
            resp = await self.http.post(
                url,
                content=message.encode("utf-8"),
                headers={"Title": title, "Tags": "satellite"},
                follow_redirects=False,
                timeout=5.0,
            )
            return 200 <= resp.status_code < 300
        if channel == "discord":
            webhook = self.settings.discord_webhook_url
            if not webhook:
                return False
            url = validate_discord_webhook(webhook)
            resp = await self.http.post(
                url,
                json={"content": f"**{title}**\n{message}"},
                follow_redirects=False,
                timeout=5.0,
            )
            return 200 <= resp.status_code < 300
        return False

    def _compute_proximity_rises(self, cfg: dict[str, Any], start_utc: datetime) -> list[datetime]:
        ts = get_timescale()
        sat = build_satellite(cfg["satellite_name"], cfg["line1"], cfg["line2"])
        obs = wgs84.latlon(
            float(cfg["latitude"]),
            float(cfg["longitude"]),
            elevation_m=float(cfg.get("elevation_m", 0.0)),
        )
        t0_dt = start_utc - timedelta(minutes=3)
        t1_dt = start_utc + timedelta(hours=6)
        t0 = ts.utc(t0_dt.year, t0_dt.month, t0_dt.day, t0_dt.hour, t0_dt.minute, t0_dt.second)
        t1 = ts.utc(t1_dt.year, t1_dt.month, t1_dt.day, t1_dt.hour, t1_dt.minute, t1_dt.second)
        t_events, events = sat.find_events(
            obs, t0, t1, altitude_degrees=float(cfg["min_elevation_deg"])
        )
        return [
            sf_t.utc_datetime().replace(tzinfo=UTC)
            for sf_t, ev in zip(t_events, events, strict=True)
            if int(ev) == 0
        ]

    async def evaluate_rules_once(
        self,
        *,
        now_utc: datetime | None = None,
        kp_override: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        """Evaluate all active alert rules once. Returns list of triggered alert payloads."""
        now = now_utc or datetime.now(UTC)
        now_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        await self.db.expire_old_alert_rules(now_iso)

        rules = await self.db.list_alert_rules(active_only=True)
        triggered: list[dict[str, Any]] = []
        kp_info = kp_override if kp_override is not None else self._latest_kp

        for rule in rules:
            try:
                alert_id = rule["alert_id"]
                rule_type = rule["rule_type"]
                channel = rule["channel"]
                cfg = rule["config"]

                if rule_type == "pass_countdown":
                    aos_dt = datetime.fromisoformat(cfg["aos_utc"].replace("Z", "+00:00"))
                    fire_dt = datetime.fromisoformat(cfg["fires_at_utc"].replace("Z", "+00:00"))
                    if now >= aos_dt:
                        await self.db.deactivate_alert_rule(alert_id)
                        continue
                    if now >= fire_dt:
                        dedupe_key = f"{alert_id}:{channel}:countdown:{cfg['aos_utc']}"
                        msg = (
                            f"{cfg['satellite_name']} ({cfg['pass_id']}) rises over {cfg['location_name']} "
                            f"at {cfg['aos_local']} (max {cfg['max_elevation_deg']}°)."
                        )
                        if await self.db.claim_delivery(
                            dedupe_key=dedupe_key,
                            alert_id=alert_id,
                            channel=channel,
                            message=msg,
                            simulated=False,
                        ):
                            ok = False
                            try:
                                ok = await self._deliver_external(channel, "SkyWatch Pass Countdown", msg)
                            except Exception:
                                ok = False
                            await self.db.update_delivery_status(dedupe_key, "sent" if ok else "failed")
                            await self.db.deactivate_alert_rule(alert_id)
                            payload = {
                                "alert_id": alert_id,
                                "rule_type": rule_type,
                                "channel": channel,
                                "dedupe_key": dedupe_key,
                                "status": "sent" if ok else "failed",
                                "simulated": False,
                                "message": msg,
                            }
                            self._broadcast("alert_triggered", payload)
                            triggered.append(payload)

                elif rule_type == "live_proximity":
                    cached = self._prox_rises_cache.get(alert_id)
                    if cached is None or (now - cached[0]).total_seconds() > 3600 or now < cached[0]:
                        rises = await asyncio.to_thread(self._compute_proximity_rises, cfg, now)
                        self._prox_rises_cache[alert_id] = (now, rises)
                    else:
                        rises = cached[1]
                    for rise_dt in rises:
                        delta_s = (now - rise_dt).total_seconds()
                        if -5.0 <= delta_s <= 120.0:
                            # Round rise_dt to nearest minute so recomputations near :59/:00 stay stable
                            rise_rounded = (rise_dt + timedelta(seconds=30)).replace(second=0, microsecond=0)
                            rise_min = rise_rounded.strftime("%Y-%m-%dT%H:%MZ")
                            dedupe_key = f"{alert_id}:{channel}:prox:{rise_min}"
                            msg = (
                                f"{cfg['satellite_name']} crossed {cfg['min_elevation_deg']}° elevation "
                                f"over {cfg['location_name']} ({rise_min})."
                            )
                            if await self.db.claim_delivery(
                                dedupe_key=dedupe_key,
                                alert_id=alert_id,
                                channel=channel,
                                message=msg,
                                simulated=False,
                            ):
                                ok = False
                                try:
                                    ok = await self._deliver_external(
                                        channel, "SkyWatch Satellite Proximity", msg
                                    )
                                except Exception:
                                    ok = False
                                await self.db.update_delivery_status(
                                    dedupe_key, "sent" if ok else "failed"
                                )
                                payload = {
                                    "alert_id": alert_id,
                                    "rule_type": rule_type,
                                    "channel": channel,
                                    "dedupe_key": dedupe_key,
                                    "status": "sent" if ok else "failed",
                                    "simulated": False,
                                    "message": msg,
                                }
                                self._broadcast("alert_triggered", payload)
                                triggered.append(payload)

                elif rule_type == "kp_threshold" and kp_info is not None:
                    threshold = float(cfg["kp_threshold"])
                    if float(kp_info["latest"]) >= threshold:
                        time_tag = str(kp_info["time_tag"])
                        dedupe_key = f"{alert_id}:{channel}:kp:{time_tag}"
                        msg = (
                            f"NOAA planetary Kp reached {kp_info['latest']} ({kp_info['label']}) "
                            f"at {time_tag}, crossing your {threshold:g} threshold."
                        )
                        if await self.db.claim_delivery(
                            dedupe_key=dedupe_key,
                            alert_id=alert_id,
                            channel=channel,
                            message=msg,
                            simulated=False,
                        ):
                            ok = False
                            try:
                                ok = await self._deliver_external(
                                    channel, "SkyWatch Space Weather Alert", msg
                                )
                            except Exception:
                                ok = False
                            await self.db.update_delivery_status(dedupe_key, "sent" if ok else "failed")
                            payload = {
                                "alert_id": alert_id,
                                "rule_type": rule_type,
                                "channel": channel,
                                "dedupe_key": dedupe_key,
                                "status": "sent" if ok else "failed",
                                "simulated": False,
                                "message": msg,
                            }
                            self._broadcast("alert_triggered", payload)
                            triggered.append(payload)
            except Exception as exc:
                logger.warning("Watcher rule %s evaluation failed: %s", rule.get("alert_id"), exc)
                continue

        return triggered

    async def simulate_alert(self, alert_id: str | None = None) -> dict[str, Any]:
        """Fire a clearly labelled in-app simulated alert; never consumes real keys or pushes externally."""
        rules = await self.db.list_alert_rules(active_only=True)
        chosen = next((r for r in rules if r["alert_id"] == alert_id), None) if alert_id else (rules[0] if rules else None)

        target_id = chosen["alert_id"] if chosen else "demo"
        if chosen and chosen["rule_type"] == "pass_countdown":
            cfg = chosen["config"]
            msg = (
                f"[SIMULATED ALERT] {cfg['satellite_name']} ({cfg['pass_id']}) rises over "
                f"{cfg['location_name']} in {cfg['lead_minutes']} min · AOS {cfg['aos_local']} "
                f"· max {cfg['max_elevation_deg']}°"
            )
        elif chosen and chosen["rule_type"] == "kp_threshold":
            msg = f"[SIMULATED ALERT] NOAA Kp crossed {chosen['config']['kp_threshold']} threshold"
        else:
            msg = "[SIMULATED ALERT] ISS (ZARYA) rises over Pune in 15 min · max 58.4° · cloud 12%"

        dedupe_key = f"sim:{target_id}:{uuid.uuid4().hex[:8]}"
        await self.db.claim_delivery(
            dedupe_key=dedupe_key,
            alert_id=target_id,
            channel="in_app",
            message=msg,
            simulated=True,
        )
        await self.db.update_delivery_status(dedupe_key, "sent")
        payload = {
            "alert_id": target_id,
            "channel": "in_app",
            "dedupe_key": dedupe_key,
            "status": "sent",
            "simulated": True,
            "message": msg,
        }
        self._broadcast("alert_triggered", payload)
        return payload

    async def send_test_push(self, channel: str = "ntfy") -> dict[str, Any]:
        """Explicit user-triggered test push to configured ntfy or Discord destination."""
        if channel not in ("ntfy", "discord"):
            raise ValueError("Test push channel must be 'ntfy' or 'discord'.")
        msg = f"SkyWatch Mission Control test notification ({utc_now_iso()})."
        ok = await self._deliver_external(channel, "SkyWatch Test Push", msg)
        if not ok:
            raise RuntimeError(f"Test push to '{channel}' failed or destination is not configured.")
        return {"status": "sent", "channel": channel, "ts": utc_now_iso()}
