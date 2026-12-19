from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Literal


class EnvelopeError(ValueError):
    """Raised when an LLM turn fails strict ReAct JSON envelope validation."""


@dataclass
class ParsedTurn:
    kind: Literal["tool_call", "final"]
    thought: str
    tool_name: str | None = None
    tool_arguments: dict[str, Any] = field(default_factory=dict)
    answer: str | None = None
    evidence_refs: list[str] = field(default_factory=list)
    extra_keys: list[str] = field(default_factory=list)


def _strip_code_fences(text: str) -> str:
    stripped = text.strip()
    if stripped.startswith("```"):
        lines = stripped.splitlines()
        lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        stripped = "\n".join(lines).strip()
        if stripped.lower().startswith("json"):
            stripped = stripped[4:].strip()
    return stripped


def parse_react_envelope(raw_text: str | None) -> ParsedTurn:
    """Strictly parse a single ReAct JSON object with complete consumption."""
    if raw_text is None or not raw_text.strip():
        raise EnvelopeError("LLM returned an empty response (response.text is None or blank).")

    cleaned = _strip_code_fences(raw_text)
    if not cleaned.startswith("{"):
        raise EnvelopeError("Response must be a single JSON object starting with '{'.")

    decoder = json.JSONDecoder()
    try:
        obj, end_idx = decoder.raw_decode(cleaned, 0)
    except json.JSONDecodeError as exc:
        raise EnvelopeError(f"Malformed JSON: {exc}") from exc

    trailing = cleaned[end_idx:].strip()
    if trailing:
        raise EnvelopeError(
            "Response contained trailing text or multiple JSON objects after the first object."
        )

    if not isinstance(obj, dict):
        raise EnvelopeError("Top-level JSON value must be an object.")

    has_tool_key = "tool_name" in obj
    has_answer_key = "answer" in obj

    if has_tool_key and has_answer_key:
        raise EnvelopeError(
            "Mixed envelope rejected: response cannot contain both 'tool_name' and 'answer'."
        )
    if not has_tool_key and not has_answer_key:
        raise EnvelopeError(
            "Response must contain either 'tool_name' (with 'tool_arguments') or 'answer'."
        )

    thought = obj.get("thought")
    if not isinstance(thought, str) or not thought.strip():
        raise EnvelopeError("Envelope must include a non-empty string 'thought' field.")

    if has_tool_key:
        tool_name = obj.get("tool_name")
        if not isinstance(tool_name, str) or not tool_name.strip():
            raise EnvelopeError("'tool_name' must be a non-empty string.")
        if "tool_arguments" not in obj or not isinstance(obj.get("tool_arguments"), dict):
            raise EnvelopeError("Tool call envelope must include 'tool_arguments' as a JSON object.")
        tool_args = obj["tool_arguments"]
        allowed = {"thought", "tool_name", "tool_arguments"}
        extra_keys = sorted(k for k in obj.keys() if k not in allowed)
        return ParsedTurn(
            kind="tool_call",
            thought=thought.strip(),
            tool_name=tool_name.strip(),
            tool_arguments=tool_args,
            extra_keys=extra_keys,
        )

    # Final answer envelope
    answer = obj.get("answer")
    if not isinstance(answer, str) or not answer.strip():
        raise EnvelopeError("'answer' must be a non-empty string.")
    if "evidence_refs" not in obj or not isinstance(obj.get("evidence_refs"), list):
        raise EnvelopeError("Final answer envelope must include 'evidence_refs' as a JSON array.")
    raw_refs = obj["evidence_refs"]
    if not all(isinstance(r, str) for r in raw_refs):
        raise EnvelopeError("'evidence_refs' must contain only step ID strings (e.g. ['step_1']).")
    allowed = {"thought", "answer", "evidence_refs"}
    extra_keys = sorted(k for k in obj.keys() if k not in allowed)
    return ParsedTurn(
        kind="final",
        thought=thought.strip(),
        answer=answer.strip(),
        evidence_refs=[r.strip() for r in raw_refs if r.strip()],
        extra_keys=extra_keys,
    )
