import type { TraceStep } from '../types';

/** Status colours and labels for trace steps, shared by the step strip, the
 *  step cards (TracePanel) and the step graph (StepGraph). */

export interface StatusLook {
  /** status chip next to the tool name */
  chip: string;
  /** timeline node: shape + colour (shape differs per status, not colour alone) */
  node: string;
  /** segment in the step strip above the timeline */
  strip: string;
  /** step card border */
  card: string;
  /** observation text colour */
  obs: string;
  /** 16x16 stroke icon path */
  icon: string;
}

function statusLook(status: TraceStep['status']): StatusLook {
  switch (status) {
    case 'OK':
      return {
        chip: 'border-sig-ok text-sig-ok',
        node: 'rounded-full border-sig-ok bg-[color-mix(in_srgb,var(--color-sig-ok)_10%,var(--color-page))] text-sig-ok',
        strip: 'border-sig-ok bg-sig-ok/10 text-sig-ok',
        card: 'border-line',
        obs: 'text-ink',
        icon: 'M3 8.5l3.2 3.2L13 4.8',
      };
    case 'SELF-CORRECTED':
      return {
        chip: 'border-sig-fix bg-sig-fix text-void',
        node: 'rounded-lg border-sig-fix bg-[color-mix(in_srgb,var(--color-sig-fix)_10%,var(--color-page))] text-sig-fix',
        strip: 'border-sig-fix bg-sig-fix/15 text-sig-fix',
        card: 'border-sig-fix/50',
        obs: 'text-ink',
        icon: 'M3 8a5 5 0 1 0 1.6-3.7M3 2.5v3h3',
      };
    case 'ERROR':
    case 'FORMAT_ERROR':
      return {
        chip: 'border-sig-err bg-sig-err text-void',
        node: 'rounded-none border-sig-err bg-[color-mix(in_srgb,var(--color-sig-err)_15%,var(--color-page))] text-sig-err',
        strip: 'border-sig-err bg-sig-err/15 text-sig-err',
        card: 'border-sig-err/50',
        obs: 'text-sig-err-hi',
        icon: 'M4 4l8 8M12 4l-8 8',
      };
    case 'FINAL':
      return {
        chip: 'border-sig-final bg-sig-final text-void',
        node: 'rounded-full border-sig-final bg-[color-mix(in_srgb,var(--color-sig-final)_15%,var(--color-page))] text-sig-final',
        strip: 'border-sig-final bg-sig-final/15 text-sig-final',
        card: 'border-sig-final/60',
        obs: 'text-ink',
        icon: 'M4 14V2.5h8l-2 3 2 3H4',
      };
    default:
      return {
        chip: 'border-edge text-mute',
        node: 'blink rounded-full border-dashed border-beam bg-page text-beam',
        strip: 'border-dim text-dim',
        card: 'border-line',
        obs: 'text-ink',
        icon: 'M4 8h.01M8 8h.01M12 8h.01',
      };
  }
}

function errorCode(observation: unknown): string | undefined {
  if (typeof observation !== 'object' || observation === null) return undefined;
  const code = (observation as { error?: { code?: unknown } }).error?.code;
  return typeof code === 'string' ? code : undefined;
}

/** NO_QUALIFYING_PASSES is a valid "nothing matched" result, not a failure:
 *  keep the error shape and icon, but show it in amber instead of red. */
export function stepLook(s: TraceStep): StatusLook {
  const look = statusLook(s.status);
  if (s.status !== 'ERROR' || errorCode(s.observation) !== 'NO_QUALIFYING_PASSES') {
    return look;
  }
  return {
    ...look,
    chip: 'border-sig-warn bg-sig-warn text-void',
    node: 'rounded-none border-sig-warn bg-[color-mix(in_srgb,var(--color-sig-warn)_15%,var(--color-page))] text-sig-warn',
    strip: 'border-sig-warn bg-sig-warn/15 text-sig-warn',
    card: 'border-sig-warn/50',
    obs: 'text-sig-warn',
  };
}

const HUMAN_TOOL_TITLES: Record<string, string> = {
  geocode_location: 'Find location',
  resolve_and_fetch_tle: 'Get orbit (TLE)',
  predict_satellite_passes: 'Predict passes',
  get_sky_weather_and_space_weather: 'Check weather',
  score_viewing_windows: 'Rank passes',
  create_sky_alert: 'Arm alert',
};

export function stepTitle(s: TraceStep): string {
  if (s.kind === 'final') return 'Final Answer';
  if (s.kind === 'format_error') return 'Format Retry';
  return s.toolName ?? '';
}

/** Short plain-English title (<= 18 chars) that fits StepGraph nodes without truncating. */
export function stepHumanTitle(s: TraceStep): string {
  if (s.kind === 'final') return 'Final Answer';
  if (s.kind === 'format_error') return 'Format Retry';
  if (s.toolName && s.toolName in HUMAN_TOOL_TITLES) {
    return HUMAN_TOOL_TITLES[s.toolName];
  }
  return s.toolName ?? '';
}

/** User-facing status badge label: NO_QUALIFYING_PASSES is a valid "no match", not a crash. */
export function stepStatusLabel(s: TraceStep): string {
  if (s.status === 'ERROR' && errorCode(s.observation) === 'NO_QUALIFYING_PASSES') {
    return 'NO MATCH';
  }
  return s.status;
}
