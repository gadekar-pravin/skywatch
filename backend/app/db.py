from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiosqlite

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS runs (
    run_id TEXT PRIMARY KEY,
    prompt TEXT NOT NULL,
    model TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT
);

CREATE TABLE IF NOT EXISTS run_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(run_id, seq)
);

CREATE TABLE IF NOT EXISTS artifacts (
    run_id TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (run_id, artifact_id)
);

CREATE TABLE IF NOT EXISTS api_cache (
    cache_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    fetched_at REAL NOT NULL,
    ttl_seconds INTEGER NOT NULL,
    is_negative INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS alert_rules (
    alert_id TEXT PRIMARY KEY,
    rule_type TEXT NOT NULL,
    channel TEXT NOT NULL,
    config_json TEXT NOT NULL,
    expires_at TEXT,
    created_at TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS alert_deliveries (
    dedupe_key TEXT PRIMARY KEY,
    alert_id TEXT NOT NULL,
    delivered_at TEXT NOT NULL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    simulated INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def utc_now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


class Database:
    """Async SQLite wrapper using WAL mode, busy_timeout, and per-key cache locks."""

    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)
        self._conn: aiosqlite.Connection | None = None
        self._write_lock = asyncio.Lock()
        self._cache_locks: dict[str, asyncio.Lock] = {}

    async def connect(self) -> None:
        if self.db_path != Path(":memory:"):
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = await aiosqlite.connect(str(self.db_path))
        self._conn.row_factory = aiosqlite.Row
        await self._conn.execute("PRAGMA journal_mode=WAL;")
        await self._conn.execute("PRAGMA busy_timeout=5000;")
        await self._conn.execute("PRAGMA foreign_keys=ON;")
        await self._conn.executescript(SCHEMA_SQL)
        await self._conn.commit()

    async def close(self) -> None:
        if self._conn is not None:
            await self._conn.close()
            self._conn = None

    @property
    def conn(self) -> aiosqlite.Connection:
        if self._conn is None:
            raise RuntimeError("Database is not connected; call await db.connect() first.")
        return self._conn

    def _lock_for_key(self, key: str) -> asyncio.Lock:
        lock = self._cache_locks.get(key)
        if lock is None:
            lock = asyncio.Lock()
            self._cache_locks[key] = lock
        return lock

    # --- Startup hygiene ---
    async def mark_stale_runs_failed(self) -> int:
        async with self._write_lock:
            cur_ids = await self.conn.execute(
                "SELECT run_id FROM runs WHERE status = 'running'"
            )
            stale_ids = [str(r["run_id"]) for r in await cur_ids.fetchall()]
            if not stale_ids:
                return 0
            now_iso = utc_now_iso()
            for run_id in stale_ids:
                seq_cur = await self.conn.execute(
                    "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM run_events WHERE run_id = ?",
                    (run_id,),
                )
                row = await seq_cur.fetchone()
                next_seq = int(row["max_seq"]) + 1 if row else 1
                env = {
                    "run_id": run_id,
                    "seq": next_seq,
                    "ts": now_iso,
                    "type": "run_failed",
                    "payload": {
                        "code": "SERVER_RESTART",
                        "message": "Run was interrupted by a server restart.",
                    },
                }
                await self.conn.execute(
                    """
                    INSERT INTO run_events (run_id, seq, event_type, payload_json, created_at)
                    VALUES (?, ?, 'run_failed', ?, ?)
                    """,
                    (run_id, next_seq, json.dumps(env), now_iso),
                )
            cur = await self.conn.execute(
                "UPDATE runs SET status = 'failed', ended_at = ? WHERE status = 'running'",
                (now_iso,),
            )
            await self.conn.commit()
            return cur.rowcount

    # --- Runs & Run Events ---
    async def create_run(
        self, run_id: str, prompt: str, model: str, started_at: str | None = None
    ) -> None:
        async with self._write_lock:
            await self.conn.execute(
                """
                INSERT INTO runs (run_id, prompt, model, status, started_at)
                VALUES (?, ?, ?, 'running', ?)
                """,
                (run_id, prompt, model, started_at or utc_now_iso()),
            )
            await self.conn.commit()

    async def finish_run(self, run_id: str, status: str) -> None:
        async with self._write_lock:
            await self.conn.execute(
                "UPDATE runs SET status = ?, ended_at = ? WHERE run_id = ?",
                (status, utc_now_iso(), run_id),
            )
            await self.conn.commit()

    async def get_run(self, run_id: str) -> dict[str, Any] | None:
        cur = await self.conn.execute("SELECT * FROM runs WHERE run_id = ?", (run_id,))
        row = await cur.fetchone()
        return dict(row) if row is not None else None

    async def list_runs(self, limit: int = 30) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            "SELECT * FROM runs ORDER BY started_at DESC LIMIT ?", (limit,)
        )
        rows = await cur.fetchall()
        return [dict(r) for r in rows]

    async def append_run_event(
        self,
        run_id: str,
        seq: int,
        event_type: str,
        envelope: dict[str, Any],
    ) -> None:
        async with self._write_lock:
            await self.conn.execute(
                """
                INSERT INTO run_events (run_id, seq, event_type, payload_json, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (run_id, seq, event_type, json.dumps(envelope), envelope.get("ts") or utc_now_iso()),
            )
            await self.conn.commit()

    async def get_run_events(
        self, run_id: str, after_seq: int = 0
    ) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            """
            SELECT seq, event_type, payload_json, created_at
            FROM run_events
            WHERE run_id = ? AND seq > ?
            ORDER BY seq ASC
            """,
            (run_id, after_seq),
        )
        rows = await cur.fetchall()
        return [json.loads(r["payload_json"]) for r in rows]

    async def get_run_artifacts(self, run_id: str) -> dict[str, dict[str, Any]]:
        cur = await self.conn.execute(
            "SELECT artifact_id, kind, payload_json FROM artifacts WHERE run_id = ?",
            (run_id,),
        )
        rows = await cur.fetchall()
        return {
            r["artifact_id"]: {"kind": r["kind"], "payload": json.loads(r["payload_json"])}
            for r in rows
        }

    async def expire_old_alert_rules(self, now_iso: str) -> int:
        async with self._write_lock:
            cur = await self.conn.execute(
                """
                UPDATE alert_rules
                SET active = 0
                WHERE active = 1 AND expires_at IS NOT NULL AND expires_at <= ?
                """,
                (now_iso,),
            )
            await self.conn.commit()
            return cur.rowcount

    # --- API Cache ---
    async def get_cache(self, cache_key: str) -> tuple[Any, bool, float] | None:
        """Return (payload, is_negative, age_seconds) if fresh, else None."""
        cur = await self.conn.execute(
            "SELECT payload_json, fetched_at, ttl_seconds, is_negative FROM api_cache WHERE cache_key = ?",
            (cache_key,),
        )
        row = await cur.fetchone()
        if row is None:
            return None
        age = time.time() - float(row["fetched_at"])
        if age > float(row["ttl_seconds"]):
            return None
        return json.loads(row["payload_json"]), bool(row["is_negative"]), age

    async def set_cache(
        self,
        cache_key: str,
        payload: Any,
        ttl_seconds: int,
        *,
        is_negative: bool = False,
    ) -> None:
        async with self._write_lock:
            await self.conn.execute(
                """
                INSERT INTO api_cache (cache_key, payload_json, fetched_at, ttl_seconds, is_negative)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    fetched_at = excluded.fetched_at,
                    ttl_seconds = excluded.ttl_seconds,
                    is_negative = excluded.is_negative
                """,
                (cache_key, json.dumps(payload), time.time(), ttl_seconds, int(is_negative)),
            )
            await self.conn.commit()

    async def cached_fetch(
        self,
        cache_key: str,
        ttl_seconds: int,
        fetcher: Callable[[], Awaitable[tuple[Any, bool]]],
        *,
        negative_ttl_seconds: int = 300,
    ) -> tuple[Any, bool, bool]:
        """Coalesce concurrent fetches per key and keep network calls outside DB write locks.

        Returns (payload, is_negative, cache_hit).
        """
        cached = await self.get_cache(cache_key)
        if cached is not None:
            payload, is_neg, _ = cached
            return payload, is_neg, True

        key_lock = self._lock_for_key(cache_key)
        async with key_lock:
            cached = await self.get_cache(cache_key)
            if cached is not None:
                payload, is_neg, _ = cached
                return payload, is_neg, True

            payload, is_neg = await fetcher()
            await self.set_cache(
                cache_key,
                payload,
                negative_ttl_seconds if is_neg else ttl_seconds,
                is_negative=is_neg,
            )
            return payload, is_neg, False

    # --- Settings ---
    async def get_setting(self, key: str) -> str | None:
        cur = await self.conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,))
        row = await cur.fetchone()
        return str(row["value"]) if row is not None else None

    async def resolve_ntfy_topic(self, env_default: str) -> str:
        """Return stored topic if explicitly set (including '' to disable), else env default."""
        stored = await self.get_setting("ntfy_topic")
        if stored is not None:
            return stored.strip()
        return env_default.strip()

    async def set_setting(self, key: str, value: str) -> None:
        async with self._write_lock:
            await self.conn.execute(
                """
                INSERT INTO app_settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (key, value),
            )
            await self.conn.commit()

    # --- Artifacts ---
    async def save_artifact(
        self, run_id: str, artifact_id: str, kind: str, payload: dict[str, Any]
    ) -> None:
        async with self._write_lock:
            await self.conn.execute(
                """
                INSERT INTO artifacts (run_id, artifact_id, kind, payload_json, created_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(run_id, artifact_id) DO UPDATE SET
                    kind = excluded.kind,
                    payload_json = excluded.payload_json,
                    created_at = excluded.created_at
                """,
                (run_id, artifact_id, kind, json.dumps(payload), utc_now_iso()),
            )
            await self.conn.commit()

    async def get_artifact(self, run_id: str, artifact_id: str) -> dict[str, Any] | None:
        cur = await self.conn.execute(
            "SELECT kind, payload_json FROM artifacts WHERE run_id = ? AND artifact_id = ?",
            (run_id, artifact_id),
        )
        row = await cur.fetchone()
        if row is None:
            return None
        return {"kind": row["kind"], "payload": json.loads(row["payload_json"])}

    # --- Alerts ---
    async def insert_alert_rule(
        self,
        *,
        alert_id: str,
        rule_type: str,
        channel: str,
        config: dict[str, Any],
        expires_at: str | None = None,
    ) -> None:
        async with self._write_lock:
            await self.conn.execute(
                """
                INSERT INTO alert_rules (alert_id, rule_type, channel, config_json, expires_at, created_at, active)
                VALUES (?, ?, ?, ?, ?, ?, 1)
                """,
                (alert_id, rule_type, channel, json.dumps(config), expires_at, utc_now_iso()),
            )
            await self.conn.commit()

    async def list_alert_rules(self, *, active_only: bool = False) -> list[dict[str, Any]]:
        query = "SELECT * FROM alert_rules"
        if active_only:
            query += " WHERE active = 1"
        query += " ORDER BY created_at DESC"
        cur = await self.conn.execute(query)
        rows = await cur.fetchall()
        return [
            {
                "alert_id": r["alert_id"],
                "rule_type": r["rule_type"],
                "channel": r["channel"],
                "config": json.loads(r["config_json"]),
                "expires_at": r["expires_at"],
                "created_at": r["created_at"],
                "active": bool(r["active"]),
            }
            for r in rows
        ]

    async def deactivate_alert_rule(self, alert_id: str) -> bool:
        async with self._write_lock:
            cur = await self.conn.execute(
                "UPDATE alert_rules SET active = 0 WHERE alert_id = ?", (alert_id,)
            )
            await self.conn.commit()
            return cur.rowcount > 0

    async def delete_alert_rule(self, alert_id: str) -> bool:
        async with self._write_lock:
            cur = await self.conn.execute(
                "DELETE FROM alert_rules WHERE alert_id = ?", (alert_id,)
            )
            await self.conn.commit()
            return cur.rowcount > 0

    async def claim_delivery(
        self,
        *,
        dedupe_key: str,
        alert_id: str,
        channel: str,
        message: str,
        simulated: bool = False,
    ) -> bool:
        """Atomically reserve a delivery key with status='pending'. Returns False if already claimed."""
        async with self._write_lock:
            cur = await self.conn.execute(
                """
                INSERT INTO alert_deliveries (dedupe_key, alert_id, delivered_at, channel, status, message, simulated)
                VALUES (?, ?, ?, ?, 'pending', ?, ?)
                ON CONFLICT(dedupe_key) DO NOTHING
                """,
                (dedupe_key, alert_id, utc_now_iso(), channel, message, int(simulated)),
            )
            await self.conn.commit()
            return cur.rowcount > 0

    async def update_delivery_status(self, dedupe_key: str, status: str) -> None:
        async with self._write_lock:
            await self.conn.execute(
                "UPDATE alert_deliveries SET status = ? WHERE dedupe_key = ?",
                (status, dedupe_key),
            )
            await self.conn.commit()

    async def list_recent_deliveries(self, limit: int = 25) -> list[dict[str, Any]]:
        cur = await self.conn.execute(
            "SELECT * FROM alert_deliveries ORDER BY delivered_at DESC LIMIT ?",
            (limit,),
        )
        rows = await cur.fetchall()
        return [
            {
                "dedupe_key": r["dedupe_key"],
                "alert_id": r["alert_id"],
                "delivered_at": r["delivered_at"],
                "channel": r["channel"],
                "status": r["status"],
                "message": r["message"],
                "simulated": bool(r["simulated"]),
            }
            for r in rows
        ]
