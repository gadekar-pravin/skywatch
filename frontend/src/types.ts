export interface PresetItem {
  preset_id: string;
  label: string;
  hint: string;
  prompt: string;
}

export interface PresetsResponse {
  default_model: string;
  models: string[];
  presets: PresetItem[];
}

export interface RunSummary {
  run_id: string;
  prompt: string;
  model: string;
  status: string;
  started_at: string;
  ended_at: string | null;
}

export interface SseEnvelope {
  run_id: string;
  seq: number;
  ts: string;
  type:
    | 'run_started'
    | 'iteration_started'
    | 'thought'
    | 'format_error'
    | 'tool_call'
    | 'tool_result'
    | 'tool_error'
    | 'artifact_update'
    | 'bare_llm_result'
    | 'llm_request'
    | 'llm_response'
    | 'final_answer'
    | 'run_completed'
    | 'run_failed';
  step_id?: string;
  payload: Record<string, unknown>;
}

/** One Gemini call as SkyWatch sent it and got it back. `newMessages` holds
 *  only the messages added since the previous call of the same run; the
 *  system instruction appears on the first call only. */
export interface LlmCall {
  callId: string;
  call: 'agent' | 'bare';
  iteration?: number;
  model: string;
  systemInstruction?: string;
  newMessages: Array<{ role: string; text: string }>;
  messageCount: number;
  response?: {
    status: 'ok' | 'error';
    text: string;
    thoughtSummary?: string;
    latencyMs?: number;
    usage?: {
      prompt_tokens?: number;
      output_tokens?: number;
      thought_tokens?: number;
      total_tokens?: number;
    };
    error?: string;
  };
}

export interface LocationArtifact {
  location_id: string;
  name: string;
  admin1?: string;
  country_code: string;
  latitude: number;
  longitude: number;
  elevation_m: number;
  timezone: string;
}

export interface TleArtifact {
  tle_artifact_id: string;
  name: string;
  norad_id: number;
  epoch_utc: string;
  age_hours: number;
  source: string;
  warnings?: Array<{ code: string; message: string }>;
}

export interface SkySample {
  time_utc: string;
  azimuth_deg: number;
  elevation_deg: number;
  sunlit: boolean;
}

export interface GroundPoint {
  lat: number;
  lon: number;
  time_utc: string;
}

export interface DopplerData {
  aos_hz: number;
  culmination_hz: number;
  closest_approach_hz: number;
  los_hz: number;
  curve: Array<{ time_utc: string; doppler_hz: number }>;
}

export interface PassRecord {
  pass_id: string;
  aos_utc: string;
  culmination_utc: string;
  closest_approach_utc: string;
  los_utc: string;
  aos_local: string;
  culmination_local: string;
  los_local: string;
  duration_seconds: number;
  duration_text: string;
  max_elevation_deg: number;
  aos_azimuth_deg: number;
  culmination_azimuth_deg: number;
  los_azimuth_deg: number;
  min_range_km: number;
  observer_sun_alt_deg: number;
  sunlit_fraction: number;
  sunlit_seconds: number;
  shadow_transitions: Array<{ time_utc: string; state: 'sunlit' | 'eclipsed' }>;
  clipped_start: boolean;
  clipped_end: boolean;
  always_visible: boolean;
  sky_samples: SkySample[];
  ground_track: GroundPoint[];
  downlink_mhz?: number;
  doppler?: DopplerData;
}

export interface PassesArtifact {
  pass_artifact_id: string;
  location_id: string;
  tle_artifact_id: string;
  location: {
    name: string;
    country_code: string;
    latitude: number;
    longitude: number;
    elevation_m: number;
    timezone: string;
  };
  satellite: {
    name: string;
    norad_id: number;
    epoch_utc: string;
    source: string;
  };
  hours_ahead: number;
  min_elevation_deg: number;
  window_start_utc: string;
  window_end_utc: string;
  downlink_mhz?: number | null;
  passes: PassRecord[];
  context_orbit_track: GroundPoint[];
}

export interface KpInfo {
  latest: number;
  time_tag: string;
  label: string;
}

export interface WeatherArtifact {
  weather_artifact_id: string;
  pass_artifact_id: string;
  per_pass: Array<{
    pass_id: string;
    hour_utc: string;
    cloud_cover_pct: number | null;
    visibility_km: number | null;
  }>;
  hourly_series: Array<{
    time_utc: string;
    cloud_cover_pct: number | null;
    visibility_km: number | null;
  }>;
  kp: KpInfo | null;
  warnings: Array<{ code: string; message: string }>;
}

export interface ScoreArtifact {
  score_artifact_id: string;
  pass_artifact_id: string;
  mode: 'optical' | 'radio';
  constraints: {
    max_cloud_pct?: number;
    prefer_evening?: boolean;
  };
  analysed: number;
  qualifying: number;
  rejected: Record<string, number>;
  ranked: Array<{
    pass_id: string;
    score: number;
    culmination_local: string;
    max_elevation_deg: number;
    cloud_cover_pct?: number;
    reason: string;
    clipped: boolean;
    doppler_khz?: { aos: number; closest_approach: number; los: number };
  }>;
  pass_statuses: Record<
    string,
    {
      rank?: number;
      score?: number;
      qualified: boolean;
      reason: string;
    }
  >;
  caveat: string;
}

export interface BareLlmResult {
  status: 'ok' | 'error';
  text: string;
  latency_ms: number;
  error?: string;
}

export interface TraceStep {
  stepId: string;
  iteration?: number;
  kind: 'tool' | 'final' | 'format_error';
  toolName?: string;
  thought?: string;
  /** Gemini's native thought summary for this turn, when the model returned one. */
  thoughtSummary?: string;
  args?: Record<string, unknown>;
  status: 'RUNNING' | 'OK' | 'ERROR' | 'SELF-CORRECTED' | 'FORMAT_ERROR' | 'FINAL';
  summary?: string;
  observation?: unknown;
  latencyMs?: number;
  selfCorrected?: boolean;
  artifactIds?: string[];
  answer?: string;
  evidenceRefs?: string[];
  droppedRefs?: string[];
}

export interface AlertRule {
  alert_id: string;
  rule_type: 'pass_countdown' | 'live_proximity' | 'kp_threshold';
  channel: 'in_app' | 'ntfy' | 'discord';
  config: Record<string, unknown>;
  expires_at: string | null;
  created_at: string;
  active: boolean;
}

export interface AlertDelivery {
  dedupe_key: string;
  alert_id: string;
  delivered_at?: string;
  channel: string;
  status: string;
  message: string;
  simulated: boolean;
}

export interface NotificationSettings {
  ntfy_topic: string;
  ntfy_configured: boolean;
  discord_configured: boolean;
}

export interface LiveSatPosition {
  name: string;
  norad_id?: number;
  /** Epoch of the TLE the position was calculated from; null if unknown. */
  tle_epoch_utc?: string | null;
  timestamp_utc: string;
  latitude: number;
  longitude: number;
  altitude_km: number;
  speed_km_s: number;
  sunlit: boolean;
}
