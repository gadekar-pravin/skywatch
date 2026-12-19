from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

import httpx

from app.config import Settings
from app.db import Database


@dataclass
class ToolOutput:
    observation: dict[str, Any]
    summary: str
    is_error: bool = False
    error_code: str | None = None
    artifact_id: str | None = None
    artifact_kind: str | None = None
    artifact_payload: dict[str, Any] | None = None


def make_error(
    code: str,
    message: str,
    hint: str,
    *,
    recovery_action: dict[str, Any] | None = None,
    extra: dict[str, Any] | None = None,
    summary: str | None = None,
) -> ToolOutput:
    err_body: dict[str, Any] = {
        "code": code,
        "message": message,
        "hint": hint,
    }
    if recovery_action is not None:
        err_body["recovery_action"] = recovery_action
    if extra:
        err_body.update(extra)
    return ToolOutput(
        observation={"status": "error", "error": err_body},
        summary=summary or f"{code}: {message}",
        is_error=True,
        error_code=code,
    )


@dataclass
class RunContext:
    run_id: str
    db: Database
    http: httpx.AsyncClient
    settings: Settings
    now_utc: datetime = field(default_factory=lambda: datetime.now(timezone.utc))
    wall_clock: Callable[[], datetime] = field(
        default_factory=lambda: (lambda: datetime.now(timezone.utc))
    )
    artifacts: dict[str, tuple[str, dict[str, Any]]] = field(default_factory=dict)
    _counters: dict[str, int] = field(default_factory=dict)

    def current_time_utc(self) -> datetime:
        dt = self.wall_clock()
        return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)

    def next_artifact_id(self, prefix: str) -> str:
        n = self._counters.get(prefix, 0) + 1
        self._counters[prefix] = n
        return f"{prefix}_{n}"

    async def save_artifact(
        self, prefix: str, kind: str, payload: dict[str, Any]
    ) -> str:
        artifact_id = self.next_artifact_id(prefix)
        self.artifacts[artifact_id] = (kind, payload)
        await self.db.save_artifact(self.run_id, artifact_id, kind, payload)
        return artifact_id

    def get_artifact(
        self, artifact_id: str, expected_kind: str | None = None
    ) -> dict[str, Any] | None:
        item = self.artifacts.get(artifact_id)
        if item is None:
            return None
        kind, payload = item
        if expected_kind is not None and kind != expected_kind:
            return None
        return payload

    def list_artifact_ids(self, kind: str | None = None) -> list[str]:
        if kind is None:
            return list(self.artifacts.keys())
        return [aid for aid, (k, _) in self.artifacts.items() if k == kind]
