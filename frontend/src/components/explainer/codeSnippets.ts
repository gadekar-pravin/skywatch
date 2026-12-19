/** Annotated pseudo-Python shown beside the How It Works visuals. Simplified
 *  from backend/app/agent/loop.py and backend/app/tools/, keeping real tool
 *  names, argument names and rules, and dropping plumbing (streaming, logs,
 *  retries, async). Arguments match the recorded Pune runs. */

/** The agent loop. Line groups below are lit by AgentLoopVisual. */
export const LOOP_CODE = [
  'tools = [                                # all the AI can choose from',
  '    "geocode_location",                  # place -> geo_1',
  '    "resolve_and_fetch_tle",             # satellite -> tle_1',
  '    "predict_satellite_passes",          # orbit math -> pass_1',
  '    "get_sky_weather_and_space_weather", # clouds, Kp -> wx_1',
  '    "score_viewing_windows",             # rank passes -> score_1',
  '    "create_sky_alert",                  # reminder -> alert_1',
  ']',
  'history = [system_prompt(tools, now_utc), question]  # clock frozen',
  'for round in range(1, 13):               # max 12; last one answers',
  '    reply = gemini.generate_json(history)  # THINK: pick a tool',
  '    if reply.kind == "final":            # enough evidence?',
  '        return reply.answer, reply.evidence_refs',
  '    result = registry.dispatch(          # ACT: check args, run Python',
  '        reply.tool_name, reply.tool_arguments)',
  '    # result is a short ticket (pass_1) or an error code + hint',
  '    history.append(f"[step_N] {result}")  # READ: seen next round',
] as const;
export const LOOP_LINES = {
  /** One line per tool in `tools`, in registry order. */
  tools: [1, 2, 3, 4, 5, 6],
  think: [9, 10],
  act: [13, 14],
  read: [15, 16],
  answer: [10, 11, 12],
} as const;

/** The visibility rule inside score_viewing_windows (optical mode). */
export const VISIBILITY_CODE = [
  '# inside score_viewing_windows, for each pass p:',
  'if p.observer_sun_alt_deg > -6:      # Is Pune\'s sky dark? No',
  '    reject(p, "daylight")            # 5 of 9 Pune passes',
  'elif p.sunlit_fraction <= 0:         # Sunlight on the ISS? No',
  '    reject(p, "eclipsed")            # 4 of 9 Pune passes',
  'elif p.cloud_cover_pct > max_cloud:  # too cloudy for your limit?',
  '    reject(p, "cloud_above_limit")   # 0 Pune passes got this far',
  'else:',
  '    score(p)                         # potentially visible: rank 0-100',
] as const;
/** Lines lit for each scene of WhyToolsVisual: day, dusk, night. */
export const VISIBILITY_LINES: readonly (readonly number[])[] = [
  [1, 2],
  [5, 7, 8],
  [3, 4],
];

/** The Pune run's five tool calls, one per round. Lit by ToolsVisual. */
export const TOOLS_CODE = [
  '# The AI asks for one tool per round; Python',
  '# keeps the big data and returns a short ticket.',
  'geocode_location(query="Pune", country_code="IN")',
  '    # -> "geo_1"',
  'resolve_and_fetch_tle(satellite_query="ISS (ZARYA)")',
  '    # -> "tle_1"',
  'predict_satellite_passes(location_id="geo_1",',
  '    tle_artifact_id="tle_1", hours_ahead=72)  # -> "pass_1"',
  'get_sky_weather_and_space_weather(pass_artifact_id="pass_1")',
  '    # -> "wx_1"',
  'score_viewing_windows(pass_artifact_id="pass_1",',
  '    weather_artifact_id="wx_1")  # -> NO_QUALIFYING_PASSES',
  '# create_sky_alert(...) not called: no pass to remind about',
] as const;
/** Lines lit for each of the six tool cards. */
export const TOOLS_LINES: readonly (readonly number[])[] = [
  [2, 3],
  [4, 5],
  [6, 7],
  [8, 9],
  [10, 11],
  [12],
];

/** The self-correction from the other recorded Pune run. Lines are lit in
 *  step with SelfCorrectionStrip's four boxes (slot = box index). */
export const FIX_CODE = [
  'resolve_and_fetch_tle(satellite_query="ISS")',
  '# Python answers with an error and a hint, not a crash:',
  '{"code": "AMBIGUOUS_TARGET",',
  ' "message": "\'ISS\' matches 18 objects on CelesTrak.",',
  ' "hint": "Re-call ... with the exact norad_id"}',
  '# Next round, the AI follows the hint:',
  'resolve_and_fetch_tle(norad_id=25544)  # -> ISS (ZARYA), "tle_1"',
] as const;
export const FIX_SLOTS: readonly (number | null)[] = [0, null, 1, 1, 2, 2, 3];
