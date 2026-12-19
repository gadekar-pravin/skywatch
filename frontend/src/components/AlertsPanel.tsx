import { useState } from 'react';
import type { AlertDelivery, AlertRule, NotificationSettings } from '../types';

interface AlertsPanelProps {
  rules: AlertRule[];
  deliveries: AlertDelivery[];
  settings: NotificationSettings | null;
  latestBanner: AlertDelivery | null;
  onDeleteRule: (alertId: string) => Promise<void>;
  onSaveNtfy: (topic: string) => Promise<void>;
  onSimulate: () => Promise<void>;
  onTestPush: (channel: 'ntfy' | 'discord') => Promise<void>;
}

const NTFY_RE = /^[A-Za-z0-9_-]{3,64}$/;

export function AlertsPanel({
  rules,
  deliveries,
  settings,
  latestBanner,
  onDeleteRule,
  onSaveNtfy,
  onSimulate,
  onTestPush,
}: AlertsPanelProps) {
  const [topicInput, setTopicInput] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const displayedTopic = topicInput ?? settings?.ntfy_topic ?? '';
  const trimmed = displayedTopic.trim();
  const slugValid = trimmed === '' || NTFY_RE.test(trimmed);

  const handleSave = async () => {
    if (!slugValid) return;
    setBusy(true);
    setFeedback(null);
    try {
      await onSaveNtfy(trimmed);
      setTopicInput(null);
      setFeedback({
        kind: 'ok',
        text: trimmed
          ? 'Saved ntfy topic slug (server builds https://ntfy.sh/<slug>).'
          : 'Cleared ntfy topic (external ntfy push disabled).',
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save topic.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async (channel: 'ntfy' | 'discord') => {
    setBusy(true);
    setFeedback(null);
    try {
      await onTestPush(channel);
      setFeedback({
        kind: 'ok',
        text: `Test push sent via ${channel}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Test push failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (alertId: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      await onDeleteRule(alertId);
      setFeedback({ kind: 'ok', text: `Removed alert ${alertId}.` });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to remove alert.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSimulate = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await onSimulate();
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Simulation failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const activeRules = rules.filter((r) => r.active);

  return (
    <section
      className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3"
      aria-labelledby="h-alerts"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="h-alerts" className="text-sm font-semibold text-slate-100">
          Watchers &amp; Alerts
        </h2>
        <span className="font-mono text-xs text-slate-400">
          {activeRules.length} active
        </span>
      </div>

      {activeRules.length === 0 ? (
        <p className="text-xs text-slate-400">
          No active watchers. Run preset 4 or ask the agent to arm a pass
          countdown, proximity, or Kp alert.
        </p>
      ) : (
        <ul className="space-y-1.5 text-xs">
          {activeRules.map((r) => (
            <li
              key={r.alert_id}
              className="flex items-start justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full border border-emerald-400/50 bg-emerald-400/10 px-1.5 py-0.5 text-xs text-emerald-300">
                    ARMED
                  </span>
                  <span className="font-mono text-slate-200">{r.rule_type}</span>
                  <span className="text-slate-400">({r.channel})</span>
                </div>
                <p className="mt-1 break-words leading-snug text-slate-400">
                  {r.rule_type === 'pass_countdown'
                    ? `${String(r.config.satellite_name ?? '')} · T-${String(r.config.lead_minutes ?? '')}m · ${String(r.config.fires_at_local ?? '')}`
                    : r.rule_type === 'kp_threshold'
                      ? `NOAA Kp ≥ ${String(r.config.kp_threshold ?? '')}`
                      : `${String(r.config.satellite_name ?? '')} ≥ ${String(r.config.min_elevation_deg ?? '')}° (${String(r.config.location_name ?? '')})`}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDelete(r.alert_id)}
                className="cursor-pointer rounded border border-slate-700 px-1.5 py-0.5 text-xs text-slate-400 hover:border-rose-400 hover:text-rose-300 disabled:opacity-50"
                aria-label={`Remove alert ${r.alert_id}`}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* ntfy topic slug config */}
      <div className="space-y-1.5 border-t border-slate-800 pt-2.5">
        <label htmlFor="ntfy-topic" className="block text-xs text-slate-300">
          ntfy.sh topic slug (server-only; never sent to LLM)
        </label>
        <div className="flex gap-1.5">
          <input
            id="ntfy-topic"
            type="text"
            value={displayedTopic}
            onChange={(e) => setTopicInput(e.target.value)}
            placeholder="e.g. skywatch-pune-demo"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-sky-400 focus:outline-none"
          />
          <button
            type="button"
            disabled={!slugValid || busy}
            onClick={() => void handleSave()}
            className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Save
          </button>
        </div>
        {!slugValid && (
          <p className="text-xs text-rose-300">
            Use 3–64 letters, digits, &lsquo;_&rsquo; or &lsquo;-&rsquo; (raw URLs rejected).
          </p>
        )}
        <p className="text-xs text-slate-500">
          Discord webhook (.env only):{' '}
          {settings?.discord_configured ? 'Configured' : 'Not set'}
        </p>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleSimulate()}
          className="cursor-pointer rounded-lg border border-amber-400/50 bg-amber-400/10 px-2.5 py-1.5 text-xs text-amber-200 hover:bg-amber-400/20"
        >
          Simulate trigger
        </button>
        <button
          type="button"
          disabled={busy || !settings?.ntfy_configured}
          onClick={() => void handleTest('ntfy')}
          className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:border-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
        >
          Test ntfy push
        </button>
        {settings?.discord_configured && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleTest('discord')}
            className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:border-sky-400 disabled:opacity-45"
          >
            Test Discord
          </button>
        )}
      </div>

      {feedback && (
        <p
          role="status"
          className={`text-xs ${feedback.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}
        >
          {feedback.text}
        </p>
      )}

      {latestBanner && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-amber-400/60 bg-amber-500/15 p-2 text-xs text-amber-100"
        >
          {latestBanner.message}
        </div>
      )}

      {deliveries.length > 0 && (
        <div className="space-y-1 border-t border-slate-800 pt-2">
          <p className="text-xs font-medium text-slate-400">Recent alert log</p>
          <ol className="max-h-28 space-y-1 overflow-y-auto font-mono text-xs text-slate-400">
            {deliveries.slice(0, 6).map((d) => (
              <li key={d.dedupe_key} className="break-words leading-snug">
                <span className={d.simulated ? 'text-amber-300' : 'text-emerald-300'}>
                  [{d.simulated ? 'SIM' : d.status.toUpperCase()}]
                </span>{' '}
                {d.message}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
