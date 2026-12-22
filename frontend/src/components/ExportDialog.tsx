import { useEffect, useRef, useState } from 'react';
import { fetchExport } from '../api';

interface ExportDialogProps {
  open: boolean;
  runId: string | null;
  onClose: () => void;
}

type TabKind = 'jsonl' | 'md' | 'readme';

export function ExportDialog({ open, runId, onClose }: ExportDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<TabKind>('jsonl');
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open || !runId) return;
    let cancelled = false;
    setContent('');
    setLoading(true);
    setError(null);
    fetchExport(runId, tab)
      .then((text) => {
        if (!cancelled) setContent(text);
      })
      .catch((err) => {
        if (!cancelled) {
          setContent('');
          setError(err instanceof Error ? err.message : 'Failed to load export.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, runId, tab]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownload = () => {
    if (!runId) return;
    const ext = tab === 'jsonl' ? 'jsonl' : 'md';
    const filename =
      tab === 'readme' ? 'README-tool-matrix.md' : `${runId}.${ext}`;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-labelledby="export-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
      className="hud-dialog frost-float m-auto w-[min(880px,94vw)] border border-beam/60 p-0 text-body"
    >
      <form method="dialog" className="space-y-3.5 p-5">
        <div className="flex items-center justify-between gap-2">
          <h2
            id="export-dialog-title"
            className="font-display text-lg font-bold uppercase tracking-[0.12em] text-white"
          >
            Grading Bundle Export
          </h2>
          <button value="close" className="btn">
            Close
          </button>
        </div>

        <p className="text-xs text-mute">
          Redacted logs auto-saved to{' '}
          <code className="font-mono text-ink">
            logs/{runId ?? 'run_<id>'}.jsonl
          </code>{' '}
          and <code className="font-mono text-ink">.md</code>. API keys,
          ntfy topics, and Discord tokens are scrubbed automatically.
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Export format">
            {(
              [
                ['jsonl', 'run.jsonl'],
                ['md', 'transcript.md'],
                ['readme', 'README tool matrix'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={tab === k}
                onClick={() => setTab(k)}
                className={`btn ${
                  tab === k ? 'border-beam bg-beam/15 text-beam' : ''
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={!content || loading || Boolean(error)}
              onClick={() => void handleCopy()}
              className="btn"
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              disabled={!content || loading || Boolean(error)}
              onClick={handleDownload}
              className="btn btn-primary"
            >
              Download
            </button>
          </div>
        </div>

        {error ? (
          <p className="text-xs text-sig-err" role="alert">
            {error}
          </p>
        ) : (
          <pre
            role="region"
            aria-label="Exported grading bundle preview"
            tabIndex={0}
            className="max-h-[420px] overflow-auto border border-line bg-well p-3 font-mono text-xs leading-relaxed text-body"
          >
            <code>{loading ? 'Loading export…' : content || '(Empty)'}</code>
          </pre>
        )}
      </form>
    </dialog>
  );
}
