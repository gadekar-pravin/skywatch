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
      className="m-auto w-[min(860px,94vw)] rounded-2xl border border-slate-700 bg-slate-900 p-0 text-slate-100 shadow-2xl"
    >
      <form method="dialog" className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id="export-dialog-title" className="text-base font-semibold">
            Grading Bundle Export
          </h2>
          <button
            value="close"
            className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-3 py-1 text-xs text-slate-200 hover:border-sky-400"
          >
            Close
          </button>
        </div>

        <p className="text-xs text-slate-400">
          Redacted logs auto-saved to{' '}
          <code className="font-mono text-slate-200">
            logs/{runId ?? 'run_<id>'}.jsonl
          </code>{' '}
          and <code className="font-mono text-slate-200">.md</code>. API keys,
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
                className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs ${
                  tab === k
                    ? 'border-sky-400 bg-sky-400/15 text-sky-200'
                    : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-slate-500'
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
              className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:border-sky-400 disabled:opacity-50"
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              disabled={!content || loading || Boolean(error)}
              onClick={handleDownload}
              className="cursor-pointer rounded-lg border border-sky-400 bg-sky-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              Download
            </button>
          </div>
        </div>

        {error ? (
          <p className="text-xs text-rose-300" role="alert">
            {error}
          </p>
        ) : (
          <pre
            role="region"
            aria-label="Exported grading bundle preview"
            tabIndex={0}
            className="max-h-[420px] overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-200"
          >
            <code>{loading ? 'Loading export…' : content || '(Empty)'}</code>
          </pre>
        )}
      </form>
    </dialog>
  );
}
