from __future__ import annotations

from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_ROOT = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(REPO_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    gemini_api_key: str = Field(default="", alias="GEMINI_API_KEY")
    gemini_model: str = Field(default="gemini-3.8-flash", alias="GEMINI_MODEL")
    discord_webhook_url: str = Field(default="", alias="DISCORD_WEBHOOK_URL")
    ntfy_topic: str = Field(default="", alias="NTFY_TOPIC")
    host: str = Field(default="127.0.0.1", alias="SKYWATCH_HOST")
    port: int = Field(default=8000, alias="SKYWATCH_PORT")
    db_path: str = Field(default="backend/data/skywatch.db", alias="SKYWATCH_DB_PATH")
    logs_dir_path: str = Field(default="logs", alias="SKYWATCH_LOGS_DIR")
    user_agent: str = "SkyWatch-MissionControl/0.1 (edu-agentic-planner)"

    @property
    def resolved_db_path(self) -> Path:
        p = Path(self.db_path)
        if p.is_absolute():
            return p
        return REPO_ROOT / p

    @property
    def fallback_tles_path(self) -> Path:
        return BACKEND_ROOT / "data" / "fallback_tles.json"

    @property
    def logs_dir(self) -> Path:
        p = Path(self.logs_dir_path)
        if p.is_absolute():
            return p
        return REPO_ROOT / p


def load_settings() -> Settings:
    return Settings()
