from __future__ import annotations

import re
from typing import Any

NTFY_SLUG_RE = re.compile(r"^[A-Za-z0-9_-]{3,64}$")
DISCORD_WEBHOOK_RE = re.compile(
    r"^https://discord\.com/api/webhooks/[0-9]+/[A-Za-z0-9_.-]+$"
)
GENERIC_DISCORD_RE = re.compile(
    r"https://discord\.com/api/webhooks/[0-9]+/[A-Za-z0-9_.-]+"
)
GENERIC_GEMINI_KEY_RE = re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b")


def validate_ntfy_topic(slug: str) -> str:
    """Validate an ntfy.sh topic slug; never accept raw URLs."""
    cleaned = slug.strip()
    if not NTFY_SLUG_RE.match(cleaned):
        raise ValueError(
            "Invalid ntfy topic slug: must be 3-64 characters using only letters, "
            "digits, '_' or '-'. Raw URLs are not allowed."
        )
    return cleaned


def build_ntfy_url(slug: str) -> str:
    """Build a fixed-host https://ntfy.sh/<slug> URL after strict validation."""
    valid_slug = validate_ntfy_topic(slug)
    return f"https://ntfy.sh/{valid_slug}"


def validate_discord_webhook(url: str) -> str:
    """Validate a Discord webhook URL strictly against the official host and path."""
    cleaned = url.strip()
    if not DISCORD_WEBHOOK_RE.match(cleaned):
        raise ValueError(
            "Invalid Discord webhook URL: must match "
            "https://discord.com/api/webhooks/<id>/<token>."
        )
    return cleaned


class SecretRedactor:
    """Scrubs configured secrets and token patterns from logs, SSE payloads, and exports."""

    def __init__(
        self,
        api_key: str = "",
        discord_webhook_url: str = "",
        ntfy_topic: str = "",
    ) -> None:
        self._secrets: list[tuple[str, str]] = []
        self._short_topic_re: re.Pattern[str] | None = None
        self.update_secrets(
            api_key=api_key,
            discord_webhook_url=discord_webhook_url,
            ntfy_topic=ntfy_topic,
        )

    def update_secrets(
        self,
        *,
        api_key: str | None = None,
        discord_webhook_url: str | None = None,
        ntfy_topic: str | None = None,
    ) -> None:
        existing = dict(self._secrets)
        if api_key is not None:
            existing = {k: v for k, v in existing.items() if v != "[REDACTED_API_KEY]"}
            if api_key.strip():
                existing[api_key.strip()] = "[REDACTED_API_KEY]"
        if discord_webhook_url is not None:
            existing = {
                k: v
                for k, v in existing.items()
                if v not in ("[REDACTED_DISCORD_WEBHOOK]", "[REDACTED_DISCORD_TOKEN]")
            }
            cleaned_hook = discord_webhook_url.strip()
            if cleaned_hook:
                existing[cleaned_hook] = "[REDACTED_DISCORD_WEBHOOK]"
                if DISCORD_WEBHOOK_RE.match(cleaned_hook):
                    token = cleaned_hook.rsplit("/", 1)[-1]
                    if len(token) >= 8:
                        existing[token] = "[REDACTED_DISCORD_TOKEN]"
        if ntfy_topic is not None:
            existing = {
                k: v
                for k, v in existing.items()
                if v not in ("[REDACTED_NTFY_TOPIC]", "[REDACTED_NTFY_URL]")
            }
            self._short_topic_re = None
            cleaned_topic = ntfy_topic.strip()
            if cleaned_topic:
                existing[f"https://ntfy.sh/{cleaned_topic}"] = "[REDACTED_NTFY_URL]"
                if len(cleaned_topic) >= 6:
                    existing[cleaned_topic] = "[REDACTED_NTFY_TOPIC]"
                else:
                    self._short_topic_re = re.compile(
                        rf"(?<![A-Za-z0-9_-]){re.escape(cleaned_topic)}(?![A-Za-z0-9_-])"
                    )
        # Replace longer strings first so full URLs are scrubbed before substrings
        self._secrets = sorted(existing.items(), key=lambda item: len(item[0]), reverse=True)

    def redact_text(self, text: str) -> str:
        result = text
        for secret, placeholder in self._secrets:
            if secret and secret in result:
                result = result.replace(secret, placeholder)
        if self._short_topic_re is not None:
            result = self._short_topic_re.sub("[REDACTED_NTFY_TOPIC]", result)
        result = GENERIC_DISCORD_RE.sub("[REDACTED_DISCORD_WEBHOOK]", result)
        result = GENERIC_GEMINI_KEY_RE.sub("[REDACTED_API_KEY]", result)
        return result

    def redact_obj(self, obj: Any) -> Any:
        if isinstance(obj, str):
            return self.redact_text(obj)
        if isinstance(obj, list):
            return [self.redact_obj(item) for item in obj]
        if isinstance(obj, tuple):
            return tuple(self.redact_obj(item) for item in obj)
        if isinstance(obj, dict):
            return {k: self.redact_obj(v) for k, v in obj.items()}
        return obj
