from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from app.security import SecretRedactor


def render_run_jsonl(records: list[dict[str, Any]], redactor: SecretRedactor) -> str:
    lines = [json.dumps(redactor.redact_obj(rec), ensure_ascii=False) for rec in records]
    return "\n".join(lines) + ("\n" if lines else "")


def render_run_markdown(
    *,
    run_id: str,
    prompt: str,
    model: str,
    started_at: str,
    records: list[dict[str, Any]],
    bare_result: dict[str, Any] | None,
    redactor: SecretRedactor,
) -> str:
    parts: list[str] = [
        f"# Run `{run_id}`",
        "",
        f"- **Model:** `{model}`",
        f"- **Started (UTC):** `{started_at}`",
        f"- **Query:** {redactor.redact_text(prompt)}",
        "",
    ]

    for rec in records:
        safe = redactor.redact_obj(rec)
        step = safe.get("step", "step")
        status = safe.get("status", "")
        tool = safe.get("tool_name") or ("final_answer" if safe.get("kind") == "final" else "format_error")
        badge = (
            f"{status} · SELF-CORRECTED"
            if safe.get("self_corrected") and status != "SELF-CORRECTED"
            else status
        )
        parts.append(f"## `{step}` · `{tool}` [{badge}]")
        if safe.get("thought"):
            parts.append(f"- **Thought:** {safe['thought']}")
        if safe.get("thought_summary"):
            parts.append("- **Full reasoning (Gemini thought summary):**")
            parts.append("")
            parts.extend(f"> {line}" if line else ">" for line in str(safe["thought_summary"]).splitlines())
            parts.append("")
        if safe.get("parsed_call"):
            parts.append(f"- **Tool call:** `{json.dumps(safe['parsed_call'], ensure_ascii=False)}`")
        if safe.get("tool_result") is not None:
            parts.append(f"- **Result summary:** {safe.get('summary', '')}")
            parts.append("```json")
            parts.append(json.dumps(safe["tool_result"], indent=2, ensure_ascii=False))
            parts.append("```")
        if safe.get("answer"):
            parts.append("")
            parts.append(safe["answer"])
            refs = safe.get("evidence_refs") or []
            if refs:
                parts.append(f"\n- **Evidence:** {', '.join(refs)}")
        parts.append("")

    if bare_result is not None:
        safe_bare = redactor.redact_obj(bare_result)
        parts.append("## Bare LLM Comparison (No Tools)")
        if safe_bare.get("status") == "ok":
            parts.append(safe_bare.get("text", ""))
        else:
            parts.append(f"_Unavailable: {safe_bare.get('error', 'failed')}_")
        parts.append("")

    return "\n".join(parts)


def write_run_logs(
    *,
    logs_dir: Path,
    run_id: str,
    prompt: str,
    model: str,
    started_at: str,
    records: list[dict[str, Any]],
    bare_result: dict[str, Any] | None,
    redactor: SecretRedactor,
) -> tuple[Path, Path]:
    logs_dir.mkdir(parents=True, exist_ok=True)
    jsonl_path = logs_dir / f"{run_id}.jsonl"
    md_path = logs_dir / f"{run_id}.md"
    jsonl_path.write_text(render_run_jsonl(records, redactor), encoding="utf-8")
    md_path.write_text(
        render_run_markdown(
            run_id=run_id,
            prompt=prompt,
            model=model,
            started_at=started_at,
            records=records,
            bare_result=bare_result,
            redactor=redactor,
        ),
        encoding="utf-8",
    )
    return jsonl_path, md_path


def build_readme_tool_matrix(logs_dir: Path) -> str:
    """Scan logs/run_*.jsonl and produce a Markdown table of tools used per run."""
    header = [
        "| Run ID | Model | Example Query | Tools Used | Self-Corrections |",
        "|---|---|---|---|---|",
    ]
    if not logs_dir.exists():
        return "\n".join(header) + "\n"

    rows: list[str] = []
    for path in sorted(logs_dir.glob("run_*.jsonl")):
        lines = [ln for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip()]
        if not lines:
            continue
        tools_ordered: list[str] = []
        self_corrections = 0
        run_id = path.stem
        model = ""
        query = ""
        for ln in lines:
            try:
                rec = json.loads(ln)
            except json.JSONDecodeError:
                continue
            model = model or str(rec.get("model", ""))
            query = query or str(rec.get("query", ""))
            tname = rec.get("tool_name")
            if tname and tname not in tools_ordered:
                tools_ordered.append(str(tname))
            if rec.get("self_corrected"):
                self_corrections += 1
        short_q = query.replace("|", "\\|").strip()
        if len(short_q) > 80:
            short_q = short_q[:77] + "..."
        rows.append(
            f"| `{run_id}` | `{model}` | {short_q} | {', '.join(tools_ordered)} | {self_corrections} |"
        )
    return "\n".join(header + rows) + "\n"
