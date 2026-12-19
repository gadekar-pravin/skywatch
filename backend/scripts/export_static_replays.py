"""Export saved runs as static JSON for the read-only replay site.

Reads from a running local backend (so replays and exports are exactly what the
UI serves, already passed through SecretRedactor) and writes into the static
build, e.g.:

    uv run python scripts/export_static_replays.py ../frontend/dist-replay

Layout written under <out>/data/:
    presets.json, runs.json, replay/<run_id>.json,
    export/<run_id>.jsonl, export/<run_id>.md, export/README-tool-matrix.md

Before finishing it scans every file it wrote for the configured secrets
(Gemini key, Discord webhook, ntfy topic) and deletes the data folder and
exits non-zero if any is found.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import load_settings  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Export saved runs as static JSON for the replay site.")
    parser.add_argument("out_dir", type=Path, help="static build folder (e.g. frontend/dist-replay)")
    parser.add_argument("--api", default="http://127.0.0.1:8000", help="local backend base URL")
    args = parser.parse_args()

    data_dir: Path = args.out_dir / "data"
    if data_dir.exists():
        shutil.rmtree(data_dir)
    (data_dir / "replay").mkdir(parents=True)
    (data_dir / "export").mkdir()

    with httpx.Client(base_url=args.api, timeout=30.0) as client:

        def get_json(path: str) -> dict:
            resp = client.get(path)
            resp.raise_for_status()
            return resp.json()

        def get_text(path: str) -> str:
            resp = client.get(path)
            resp.raise_for_status()
            return resp.text

        presets = get_json("/api/presets")
        runs = get_json("/api/runs?limit=100")["runs"]
        notif = get_json("/api/settings/notifications")

        (data_dir / "presets.json").write_text(json.dumps(presets), encoding="utf-8")
        (data_dir / "runs.json").write_text(json.dumps({"runs": runs}), encoding="utf-8")
        for run in runs:
            run_id = run["run_id"]
            replay = get_json(f"/api/runs/{run_id}/replay")
            (data_dir / "replay" / f"{run_id}.json").write_text(json.dumps(replay), encoding="utf-8")
            for fmt in ("jsonl", "md"):
                text = get_text(f"/api/runs/{run_id}/export?format={fmt}")
                (data_dir / "export" / f"{run_id}.{fmt}").write_text(text, encoding="utf-8")
        if runs:
            readme = get_text(f"/api/runs/{runs[0]['run_id']}/export?format=readme")
            (data_dir / "export" / "README-tool-matrix.md").write_text(readme, encoding="utf-8")

    settings = load_settings()
    secrets = {
        "GEMINI_API_KEY": settings.gemini_api_key,
        "DISCORD_WEBHOOK_URL": settings.discord_webhook_url,
        "ntfy topic (.env)": settings.ntfy_topic,
        "ntfy topic (saved setting)": notif.get("ntfy_topic") or "",
    }
    secrets = {name: value for name, value in secrets.items() if len(value) >= 6}
    leaks = [
        f"{path.relative_to(args.out_dir)}: {name}"
        for path in sorted(data_dir.rglob("*"))
        if path.is_file()
        for name, value in secrets.items()
        if value in path.read_text(encoding="utf-8")
    ]
    if leaks:
        shutil.rmtree(data_dir)
        print("Secret found; nothing exported:\n  " + "\n  ".join(leaks), file=sys.stderr)
        return 1

    files = sum(1 for p in data_dir.rglob("*") if p.is_file())
    print(f"Exported {len(runs)} runs ({files} files) to {data_dir}; checked for {len(secrets)} secrets, none found.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
