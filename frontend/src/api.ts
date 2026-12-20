import type {
  AlertDelivery,
  AlertRule,
  KpInfo,
  LiveSatPosition,
  NotificationSettings,
  PresetsResponse,
  RunSummary,
  SseEnvelope,
} from './types';

/** Read-only replay site: saved runs are served as static JSON (written by
 *  backend/scripts/export_static_replays.py) and there is no backend. */
export const IS_STATIC_REPLAY = import.meta.env.VITE_STATIC_REPLAY === '1';
const DATA = `${import.meta.env.BASE_URL}data`;

function notInStaticSite(): Promise<never> {
  return Promise.reject(
    new Error('Not available on the read-only replay site.')
  );
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  if (!resp.ok) {
    let detail = `${resp.status} ${resp.statusText}`;
    try {
      const body = (await resp.json()) as { detail?: string };
      if (body.detail) detail = body.detail;
    } catch {
      // ignore non-JSON error
    }
    throw new Error(detail);
  }
  return (await resp.json()) as T;
}

export function fetchPresets(): Promise<PresetsResponse> {
  if (IS_STATIC_REPLAY) return apiJson<PresetsResponse>(`${DATA}/presets.json`);
  return apiJson<PresetsResponse>('/api/presets');
}

export function fetchRuns(): Promise<{ runs: RunSummary[] }> {
  if (IS_STATIC_REPLAY) return apiJson<{ runs: RunSummary[] }>(`${DATA}/runs.json`);
  return apiJson<{ runs: RunSummary[] }>('/api/runs');
}

export function startRun(body: {
  prompt: string;
  compare_bare_llm: boolean;
  preset_id?: string;
  model?: string;
}): Promise<{ run_id: string }> {
  if (IS_STATIC_REPLAY) return notInStaticSite();
  return apiJson<{ run_id: string }>('/api/runs', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function fetchReplay(
  runId: string
): Promise<{ run: RunSummary; events: SseEnvelope[] }> {
  if (IS_STATIC_REPLAY) {
    return apiJson(`${DATA}/replay/${encodeURIComponent(runId)}.json`);
  }
  return apiJson<{ run: RunSummary; events: SseEnvelope[] }>(
    `/api/runs/${encodeURIComponent(runId)}/replay`
  );
}

export async function fetchExport(
  runId: string,
  format: 'jsonl' | 'md' | 'readme'
): Promise<string> {
  const url = !IS_STATIC_REPLAY
    ? `/api/runs/${encodeURIComponent(runId)}/export?format=${format}`
    : format === 'readme'
      ? `${DATA}/export/README-tool-matrix.md`
      : `${DATA}/export/${encodeURIComponent(runId)}.${format}`;
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Export failed: ${resp.status}`);
  }
  return resp.text();
}

export function fetchAlerts(): Promise<{
  rules: AlertRule[];
  deliveries: AlertDelivery[];
}> {
  if (IS_STATIC_REPLAY) return Promise.resolve({ rules: [], deliveries: [] });
  return apiJson('/api/alerts');
}

export function deleteAlert(alertId: string): Promise<{ deleted: boolean }> {
  if (IS_STATIC_REPLAY) return notInStaticSite();
  return apiJson(`/api/alerts/${encodeURIComponent(alertId)}`, {
    method: 'DELETE',
  });
}

export function simulateAlert(alertId?: string): Promise<AlertDelivery> {
  if (IS_STATIC_REPLAY) return notInStaticSite();
  return apiJson('/api/alerts/simulate', {
    method: 'POST',
    body: JSON.stringify({ alert_id: alertId ?? null }),
  });
}

export function sendTestPush(
  channel: 'ntfy' | 'discord'
): Promise<{ status: string; channel: string; ts: string }> {
  if (IS_STATIC_REPLAY) return notInStaticSite();
  return apiJson('/api/alerts/test-push', {
    method: 'POST',
    body: JSON.stringify({ channel }),
  });
}

export function fetchNotificationSettings(): Promise<NotificationSettings> {
  if (IS_STATIC_REPLAY) {
    return Promise.resolve({
      ntfy_topic: '',
      ntfy_configured: false,
      discord_configured: false,
    });
  }
  return apiJson('/api/settings/notifications');
}

export function updateNotificationSettings(
  ntfyTopic: string
): Promise<{ ntfy_topic: string; ntfy_configured: boolean }> {
  if (IS_STATIC_REPLAY) return notInStaticSite();
  return apiJson('/api/settings/notifications', {
    method: 'PUT',
    body: JSON.stringify({ ntfy_topic: ntfyTopic }),
  });
}

const RUN_EVENT_TYPES: SseEnvelope['type'][] = [
  'run_started',
  'iteration_started',
  'thought',
  'format_error',
  'tool_call',
  'tool_result',
  'tool_error',
  'artifact_update',
  'bare_llm_result',
  'llm_request',
  'llm_response',
  'final_answer',
  'run_completed',
  'run_failed',
];

export function openRunStream(
  runId: string,
  onEvent: (env: SseEnvelope) => void,
  onError: (msg: string) => void
): () => void {
  const es = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream`);
  let closed = false;

  const closeStream = () => {
    if (!closed) {
      closed = true;
      es.close();
    }
  };

  for (const evType of RUN_EVENT_TYPES) {
    es.addEventListener(evType, (e) => {
      try {
        const parsed = JSON.parse((e as MessageEvent).data) as SseEnvelope;
        onEvent(parsed);
        if (parsed.type === 'run_completed' || parsed.type === 'run_failed') {
          closeStream();
        }
      } catch {
        // ignore malformed frame
      }
    });
  }

  es.onerror = () => {
    if (!closed && es.readyState === EventSource.CLOSED) {
      onError('Run event stream disconnected.');
      closeStream();
    }
  };

  return closeStream;
}

export function openMonitorStream(handlers: {
  onPosition: (pos: LiveSatPosition) => void;
  onAlert: (delivery: AlertDelivery) => void;
  onKp: (kp: KpInfo) => void;
}): () => void {
  if (IS_STATIC_REPLAY) return () => {};
  const es = new EventSource('/api/monitor/stream');

  es.addEventListener('sat_position', (e) => {
    try {
      const msg = JSON.parse((e as MessageEvent).data) as {
        payload: LiveSatPosition;
      };
      handlers.onPosition(msg.payload);
    } catch {
      // ignore
    }
  });

  es.addEventListener('alert_triggered', (e) => {
    try {
      const msg = JSON.parse((e as MessageEvent).data) as {
        payload: AlertDelivery;
      };
      handlers.onAlert(msg.payload);
    } catch {
      // ignore
    }
  });

  es.addEventListener('kp_update', (e) => {
    try {
      const msg = JSON.parse((e as MessageEvent).data) as { payload: KpInfo };
      handlers.onKp(msg.payload);
    } catch {
      // ignore
    }
  });

  return () => es.close();
}
