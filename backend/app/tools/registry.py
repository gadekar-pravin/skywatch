from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ValidationError

from app.tools.alerts import CreateAlertArgs, create_sky_alert
from app.tools.celestrak import ResolveTleArgs, resolve_and_fetch_tle
from app.tools.common import RunContext, ToolOutput, make_error
from app.tools.geocode import GeocodeArgs, geocode_location
from app.tools.passes import PredictPassesArgs, predict_satellite_passes
from app.tools.scoring import ScoreWindowsArgs, score_viewing_windows
from app.tools.weather import WeatherArgs, get_sky_weather_and_space_weather


@dataclass(frozen=True)
class ToolSpec:
    name: str
    description: str
    args_model: type[BaseModel]
    handler: Callable[[Any, RunContext], Awaitable[ToolOutput]]


TOOL_SPECS: list[ToolSpec] = [
    ToolSpec(
        name="geocode_location",
        description=(
            "Resolve a city or place name to latitude, longitude, elevation, and timezone "
            "via Open-Meteo Geocoding. Returns location_id (e.g. 'geo_1') or AMBIGUOUS_TARGET."
        ),
        args_model=GeocodeArgs,
        handler=geocode_location,
    ),
    ToolSpec(
        name="resolve_and_fetch_tle",
        description=(
            "Search CelesTrak by satellite_query OR fetch orbital elements directly by exact norad_id "
            "(provide exactly one). Returns tle_artifact_id (e.g. 'tle_1') or AMBIGUOUS_TARGET with NORAD IDs."
        ),
        args_model=ResolveTleArgs,
        handler=resolve_and_fetch_tle,
    ),
    ToolSpec(
        name="predict_satellite_passes",
        description=(
            "Propagate SGP4 passes above min_elevation_deg over a resolved location_id using tle_artifact_id. "
            "Computes AOS/culmination/closest-approach/LOS, twilight, sunlit/eclipse transitions, and optional RF Doppler. "
            "Returns pass_artifact_id (e.g. 'pass_1')."
        ),
        args_model=PredictPassesArgs,
        handler=predict_satellite_passes,
    ),
    ToolSpec(
        name="get_sky_weather_and_space_weather",
        description=(
            "Fetch Open-Meteo hourly cloud cover and visibility aligned to pass_artifact_id (in UTC) "
            "plus latest observed NOAA SWPC planetary Kp index. Returns weather_artifact_id (e.g. 'wx_1')."
        ),
        args_model=WeatherArgs,
        handler=get_sky_weather_and_space_weather,
    ),
    ToolSpec(
        name="score_viewing_windows",
        description=(
            "Score and rank passes in 'optical' mode (requires matching weather_artifact_id, dark sky, sunlit pass, low cloud) "
            "or 'radio' mode (elevation + duration; ignores daylight/cloud). Returns score_artifact_id or NO_QUALIFYING_PASSES."
        ),
        args_model=ScoreWindowsArgs,
        handler=score_viewing_windows,
    ),
    ToolSpec(
        name="create_sky_alert",
        description=(
            "Arm a persistent alert rule ('pass_countdown', 'live_proximity', or 'kp_threshold') "
            "using channel enum ('in_app', 'ntfy', 'discord'). Never pass URLs or topic slugs."
        ),
        args_model=CreateAlertArgs,
        handler=create_sky_alert,
    ),
]


class ToolRegistry:
    def __init__(self, specs: list[ToolSpec] | None = None) -> None:
        self._specs: dict[str, ToolSpec] = {s.name: s for s in (specs or TOOL_SPECS)}

    @property
    def tool_names(self) -> list[str]:
        return list(self._specs.keys())

    def describe_for_prompt(self) -> str:
        lines: list[str] = []
        for idx, spec in enumerate(self._specs.values(), start=1):
            schema = spec.args_model.model_json_schema()
            props = schema.get("properties", {})
            required = set(schema.get("required", []))
            arg_parts = []
            for pname, pmeta in props.items():
                req_mark = "*" if pname in required else "?"
                ptype = pmeta.get("type") or (
                    " | ".join(
                        str(x.get("type") or x.get("enum"))
                        for x in pmeta.get("anyOf", [])
                    )
                )
                pdesc = pmeta.get("description", "")
                arg_parts.append(f"    - {pname} ({ptype}{req_mark}): {pdesc}")
            lines.append(f"{idx}. {spec.name}\n   {spec.description}\n   Arguments (*=required):\n" + "\n".join(arg_parts))
        return "\n\n".join(lines)

    async def dispatch(
        self, tool_name: str, raw_args: dict[str, Any], ctx: RunContext
    ) -> ToolOutput:
        spec = self._specs.get(tool_name)
        if spec is None:
            return make_error(
                "VALIDATION_ERROR",
                f"Unknown tool '{tool_name}'.",
                f"Choose one of the registered tools: {self.tool_names}.",
                extra={"available_tools": self.tool_names},
            )

        if not isinstance(raw_args, dict):
            return make_error(
                "VALIDATION_ERROR",
                f"tool_arguments for '{tool_name}' must be a JSON object.",
                f"Pass valid fields: {list(spec.args_model.model_fields.keys())}.",
                extra={"valid_fields": list(spec.args_model.model_fields.keys())},
            )

        try:
            validated = spec.args_model.model_validate(raw_args)
        except ValidationError as exc:
            details = [
                {
                    "field": ".".join(str(p) for p in err.get("loc", ())) or "__root__",
                    "message": err.get("msg", ""),
                }
                for err in exc.errors()
            ]
            return make_error(
                "VALIDATION_ERROR",
                f"Invalid arguments for '{tool_name}': {details[0]['message'] if details else str(exc)}",
                f"Valid fields for {tool_name}: {list(spec.args_model.model_fields.keys())}.",
                extra={
                    "validation_errors": details,
                    "valid_fields": list(spec.args_model.model_fields.keys()),
                    "available_artifacts": ctx.list_artifact_ids(),
                },
            )

        try:
            output = await spec.handler(validated, ctx)
            # Enforce ~1.5 KB cap check awareness (observations stay compact by design)
            if len(json.dumps(output.observation)) > 3000 and not output.is_error:
                # Truncate any large list fields safely if ever exceeded
                for k, v in list(output.observation.items()):
                    if isinstance(v, list) and len(v) > 5:
                        output.observation[k] = v[:5]
            return output
        except Exception as exc:  # pragma: no cover - defensive catch-all
            return make_error(
                "INTERNAL_ERROR",
                f"Tool '{tool_name}' failed unexpectedly: {exc}",
                "Do not retry identically; report the failure or try an alternative approach.",
            )
