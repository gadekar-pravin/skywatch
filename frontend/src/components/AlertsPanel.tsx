import { useEffect, useRef, useState } from 'react';
import type { AlertDelivery, AlertRule, NotificationSettings } from '../types';

interface AlertsPanelProps {
  open: boolean;
  onClose: () => void;
  rules: AlertRule[];
  deliveries: AlertDelivery[];
  settings: NotificationSettings | null;
  onDeleteRule: (alertId: string) => Promise<void>;
  onSaveNtfy: (topic: string) => Promise<void>;
  onSimulate: () => Promise<void>;
  onTestPush: (channel: 'ntfy' | 'discord') => Promise<void>;
}

const NTFY_RE = /^[A-Za-z0-9_-]{3,64}$/;

const RULE_TYPE_LABELS: Record<AlertRule['rule_type'], string> = {
  pass_countdown: 'Pass countdown reminder',
  live_proximity: 'Overhead proximity alert',
  kp_threshold: 'Space weather (Kp) alert',
};

// Rendered as a right-hand drawer (<dialog>, same open/close pattern as
// ExportDialog). It stays mounted so form state survives closing it.
export function AlertsPanel({
  open,
  onClose,
  rules,
  deliveries,
  settings,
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
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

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
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-labelledby="h-alerts"
      {...({ closedby: 'any' } as Record<string, string>)}
      className="paper hud-dialog frost-float my-0 ml-auto mr-0 h-dvh max-h-dvh w-[min(380px,94vw)] max-w-none border-l border-beam/60 p-0 text-body"
    >
      <section className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id="h-alerts" className="hud-title">
            Watchers &amp; Alerts
          </h2>
          <div className="flex items-center gap-2">
            <span
              className={`lbl ${activeRules.length > 0 ? 'text-sig-ok' : ''}`}
            >
              {activeRules.length} active
            </span>
            <form method="dialog">
              <button value="close" className="btn min-h-7 px-2">
                Close
              </button>
            </form>
          </div>
        </div>

        {activeRules.length === 0 ? (
          <p className="text-xs text-mute">
            No active watchers. Try the pass-reminder example or ask the agent
            to set a pass countdown, proximity, or Kp alert.
          </p>
        ) : (
          <ul className="space-y-2 text-xs">
            {activeRules.map((r) => (
              <li
                key={r.alert_id}
                className="space-y-1.5 border border-sig-ok/40 bg-sig-ok/5 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold tracking-[0.14em] text-sig-ok">
                    <span
                      aria-hidden="true"
                      className="blink h-2 w-2 rounded-full bg-sig-ok"
                    />
                    ARMED
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDelete(r.alert_id)}
                    className="btn min-h-7 px-2 hover:border-sig-err hover:text-sig-err"
                    aria-label={`Remove alert ${r.alert_id}`}
                  >
                    Remove
                  </button>
                </div>
                <div className="font-sans text-xs font-semibold text-ink">
                  {RULE_TYPE_LABELS[r.rule_type] ?? r.rule_type}{' '}
                  <span className="font-mono font-normal text-mute">
                    ({r.channel})
                  </span>
                </div>
                <p className="break-words leading-snug text-mute">
                  {r.rule_type === 'pass_countdown'
                    ? `${String(r.config.satellite_name ?? '')} · T-${String(r.config.lead_minutes ?? '')}m · ${String(r.config.fires_at_local ?? '')}`
                    : r.rule_type === 'kp_threshold'
                      ? `Space Weather Kp ≥ ${String(r.config.kp_threshold ?? '')}`
                      : `${String(r.config.satellite_name ?? '')} ≥ ${String(r.config.min_elevation_deg ?? '')}° (${String(r.config.location_name ?? '')})`}
                </p>
              </li>
            ))}
          </ul>
        )}

        {/* ntfy topic slug config */}
        <div className="space-y-1.5 border-t border-line pt-3">
          <label htmlFor="ntfy-topic" className="block text-xs font-medium text-ink">
            Push notifications (ntfy.sh topic)
          </label>
          <p className="text-xs text-mute">
            Optional: enter a topic name for phone or desktop alerts — stored on
            the server, never sent to the AI.
          </p>
          <div className="flex gap-1.5">
            <input
              id="ntfy-topic"
              type="text"
              value={displayedTopic}
              onChange={(e) => setTopicInput(e.target.value)}
              placeholder="e.g. skywatch-pune-demo"
              autoComplete="off"
              spellCheck={false}
              className="field min-h-9 min-w-0 flex-1 px-2.5 font-mono text-xs"
            />
            <button
              type="button"
              disabled={!slugValid || busy}
              onClick={() => void handleSave()}
              className="btn"
            >
              Save
            </button>
          </div>
          {!slugValid && (
            <p className="text-xs text-sig-err">
              Use 3–64 letters, digits, &lsquo;_&rsquo; or &lsquo;-&rsquo; (raw URLs rejected).
            </p>
          )}
          <p className="text-xs text-dim">
            Discord webhook (.env only):{' '}
            {settings?.discord_configured ? 'Configured' : 'Not set'}
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSimulate()}
            className="btn border-sig-warn text-sig-warn hover:bg-sig-warn/10"
          >
            Simulate trigger
          </button>
          <button
            type="button"
            disabled={busy || !settings?.ntfy_configured}
            onClick={() => void handleTest('ntfy')}
            className="btn"
          >
            Test ntfy push
          </button>
          {settings?.discord_configured && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleTest('discord')}
              className="btn"
            >
              Test Discord
            </button>
          )}
        </div>

        {feedback && (
          <p
            role="status"
            className={`text-xs ${feedback.kind === 'ok' ? 'text-sig-ok' : 'text-sig-err'}`}
          >
            {feedback.text}
          </p>
        )}

        {deliveries.length > 0 && (
          <div className="space-y-1.5 border-t border-line pt-3">
            <p className="lbl">Recent alert log</p>
            <ol className="max-h-28 space-y-1 overflow-y-auto font-mono text-xs text-mute">
              {deliveries.slice(0, 6).map((d) => (
                <li key={d.dedupe_key} className="break-words leading-snug">
                  <span className={d.simulated ? 'text-sig-warn' : 'text-sig-ok'}>
                    [{d.simulated ? 'SIM' : d.status.toUpperCase()}]
                  </span>{' '}
                  {d.message}
                </li>
              ))}
            </ol>
          </div>
        )}
      </section>
    </dialog>
  );
}
