import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import type { LlmCall } from '../types';
import { FullReasoning } from './FullReasoning';

type RunStatus = 'idle' | 'running' | 'completed' | 'failed';
type View = 'readable' | 'exact';

const TOOL_RESULT = /^\[(step_\d+)\] ([\s\S]*)$/;
const INLINE_ARRAY_MAX = 72;

function isScalar(v: unknown): boolean {
  return v === null || ['string', 'number', 'boolean'].includes(typeof v);
}

/** A value that fits on one line, or null if it needs a block. */
function inline(v: unknown): string | null {
  if (v === null) return 'null';
  if (typeof v === 'string') return v.includes('\n') ? null : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    if (v.length === 0) return '[]';
    if (!v.every(isScalar)) return null;
    const parts = v.map(inline);
    if (parts.some((s) => s === null)) return null;
    const joined = `[${parts.join(', ')}]`;
    return joined.length <= INLINE_ARRAY_MAX ? joined : null;
  }
  if (typeof v === 'object' && Object.keys(v as object).length === 0) return '{}';
  return null;
}

/** Lines for a value that needs a block, indented by `ind`. */
function block(v: unknown, ind: string): string[] {
  if (typeof v === 'string') return v.split('\n').map((l) => ind + l);
  if (Array.isArray(v)) {
    return v.flatMap((item) => {
      const one = inline(item);
      if (one !== null) return [`${ind}- ${one}`];
      if (typeof item === 'string') return [`${ind}- |`, ...block(item, `${ind}    `)];
      const sub = block(item, `${ind}  `);
      return [`${ind}- ${sub[0].slice(ind.length + 2)}`, ...sub.slice(1)];
    });
  }
  return Object.entries(v as Record<string, unknown>).flatMap(([k, val]) => {
    const one = inline(val);
    if (one !== null) return [`${ind}${k}: ${one}`];
    if (typeof val === 'string') return [`${ind}${k}: |`, ...block(val, `${ind}  `)];
    return [`${ind}${k}:`, ...block(val, `${ind}  `)];
  });
}

/** JSON as indented `key: value` lines (multi-line strings kept as text);
 *  anything that isn't JSON comes back unchanged. */
function readableJson(text: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return text;
  }
  return inline(value) ?? block(value, '').join('\n');
}

function MarkdownText({ children }: { children: string }) {
  return (
    <div className="answer-md text-[13px] leading-relaxed text-body">
      {/* LLM text: raw HTML is not rendered and images are dropped. */}
      <Markdown disallowedElements={['img']} unwrapDisallowed>
        {children}
      </Markdown>
    </div>
  );
}

/** An agent reply in readable form: fields as `key: value` lines, except
 *  the final `answer`, which is Markdown and is rendered as such. */
function EnvelopeView({ text }: { text: string }) {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return <Body tone="text-ink">{text}</Body>;
  }
  const entries =
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value as Record<string, unknown>)
      : [];
  if (entries.length === 0) {
    return <Body tone="text-ink">{readableJson(text)}</Body>;
  }
  return (
    <div className="space-y-1.5">
      {entries.map(([k, v]) =>
        k === 'answer' && typeof v === 'string' ? (
          <div key={k}>
            <Body tone="text-ink">answer:</Body>
            <div className="ml-2 mt-1 border-l border-line pl-3">
              <MarkdownText>{v}</MarkdownText>
            </div>
          </div>
        ) : (
          <Body key={k} tone="text-ink">
            {block({ [k]: v }, '').join('\n')}
          </Body>
        )
      )}
    </div>
  );
}

function Body({ children, tone = 'text-body' }: { children: string; tone?: string }) {
  return (
    <pre className={`whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed ${tone}`}>
      {children}
    </pre>
  );
}

function Label({ children, tone }: { children: ReactNode; tone: string }) {
  return (
    <p className={`mb-1 font-mono text-[11px] font-bold uppercase tracking-[0.14em] ${tone}`}>
      {children}
    </p>
  );
}

function PromptMessage({
  role,
  text,
  isQuestion,
  view,
}: {
  role: string;
  text: string;
  isQuestion: boolean;
  view: View;
}) {
  if (role === 'model') {
    // The model's earlier reply, resent as history; it's shown in full as
    // the previous call's response, so keep it folded here.
    return (
      <details className="trace-details">
        <summary className="font-mono text-[11px] uppercase tracking-[0.14em] text-mute hover:text-white">
          Model's previous reply, sent back as history ({text.length.toLocaleString()} chars)
        </summary>
        <div className="mt-1.5">
          {view === 'readable' ? <EnvelopeView text={text} /> : <Body>{text}</Body>}
        </div>
      </details>
    );
  }
  const tool = TOOL_RESULT.exec(text);
  if (tool) {
    return (
      <div>
        <Label tone="text-sig-fix">Tool result · {tool[1]}</Label>
        <Body>{view === 'readable' ? readableJson(tool[2]) : text}</Body>
      </div>
    );
  }
  return (
    <div>
      <Label tone="text-beam">{isQuestion ? 'User question' : 'SkyWatch instruction'}</Label>
      <Body tone="text-ink">{text}</Body>
    </div>
  );
}

function formatUsage(r: NonNullable<LlmCall['response']>): string {
  const parts: string[] = [];
  if (r.latencyMs !== undefined) parts.push(`${(r.latencyMs / 1000).toFixed(1)} s`);
  const u = r.usage;
  if (u?.prompt_tokens !== undefined) parts.push(`${u.prompt_tokens.toLocaleString()} tokens in`);
  if (u?.output_tokens !== undefined) parts.push(`${u.output_tokens.toLocaleString()} out`);
  if (u?.thought_tokens !== undefined) parts.push(`${u.thought_tokens.toLocaleString()} thinking`);
  return parts.join(' · ');
}

const CallCard = memo(function CallCard({
  call,
  index,
  status,
  view,
}: {
  call: LlmCall;
  index: number;
  status: RunStatus;
  view: View;
}) {
  const isBare = call.call === 'bare';
  const title = isBare
    ? 'Bare LLM comparison (no tools)'
    : `Call ${index}${call.iteration !== undefined ? ` · iteration ${call.iteration}` : ''}`;
  const r = call.response;
  const stats = r ? formatUsage(r) : '';

  return (
    <article className="border border-line bg-void/50 p-3" aria-label={title}>
      <header className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="font-mono text-xs font-bold uppercase tracking-[0.12em] text-white">
          {title}
        </h3>
        <p className="font-mono text-[11px] text-mute">
          {call.model}
          {!isBare && ` · ${call.messageCount} message${call.messageCount === 1 ? '' : 's'} in history`}
        </p>
      </header>

      <div className="space-y-3 border-l-2 border-beam/70 bg-beam/5 py-2 pl-3 pr-2">
        <Label tone="text-beam">
          Prompt sent{!isBare && !call.systemInstruction ? ' (new since the previous call)' : ''}
        </Label>
        {call.systemInstruction && (
          <details open className="trace-details">
            <summary className="font-mono text-[11px] uppercase tracking-[0.14em] text-beam hover:text-white">
              System instruction{!isBare && ' (sent with every call)'}
            </summary>
            <div className="mt-1.5">
              <Body>{call.systemInstruction}</Body>
            </div>
          </details>
        )}
        {call.newMessages.map((m, i) => (
          <PromptMessage
            key={i}
            role={m.role}
            text={m.text}
            isQuestion={(isBare || index === 1) && i === 0 && m.role === 'user'}
            view={view}
          />
        ))}
      </div>

      <div
        className={`mt-2.5 space-y-2 border-l-2 py-2 pl-3 pr-2 ${
          r?.status === 'error' ? 'border-sig-err bg-sig-err/5' : 'border-sig-ok/80 bg-sig-ok/5'
        }`}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <Label tone={r?.status === 'error' ? 'text-sig-err' : 'text-sig-ok'}>Response</Label>
          {stats && <p className="font-mono text-[11px] text-mute">{stats}</p>}
        </div>
        {!r ? (
          status === 'running' ? (
            <p className="animate-pulse font-mono text-xs text-dim">Waiting for Gemini…</p>
          ) : (
            <p className="font-mono text-xs text-dim">No reply recorded.</p>
          )
        ) : r.status === 'error' ? (
          <Body tone="text-sig-err-hi">{r.error ?? 'The call failed.'}</Body>
        ) : (
          <>
            {r.thoughtSummary && (
              <FullReasoning key={r.thoughtSummary} summary={r.thoughtSummary} stepId={title} />
            )}
            {!r.text.trim() ? (
              <p className="font-mono text-xs text-sig-warn">Gemini returned no text.</p>
            ) : view === 'exact' ? (
              <Body tone="text-ink">{r.text}</Body>
            ) : isBare ? (
              <MarkdownText>{r.text}</MarkdownText>
            ) : (
              <EnvelopeView text={r.text} />
            )}
          </>
        )}
      </div>
    </article>
  );
});

/** Every Gemini call of the run, prompt and reply, as they happen. */
export function LlmIoPanel({ calls, status }: { calls: LlmCall[]; status: RunStatus }) {
  const [view, setView] = useState<View>('readable');
  const scrollRef = useRef<HTMLDivElement>(null);
  // Follow new calls while the reader is at the bottom; stop once they scroll up.
  const followRef = useRef(true);

  const onScroll = () => {
    const el = scrollRef.current;
    if (el) followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && followRef.current) el.scrollTop = el.scrollHeight;
  }, [calls]);

  // A new run starts at the bottom again.
  const firstId = calls[0]?.callId;
  useEffect(() => {
    followRef.current = true;
  }, [firstId]);

  let agentIndex = 0;
  const numbered = calls.map((c) => ({ c, n: c.call === 'agent' ? ++agentIndex : 0 }));

  return (
    <section aria-labelledby="h-llm-io" className="hud border-beam/40 p-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2
            id="h-llm-io"
            className="font-display text-xl font-bold uppercase tracking-[0.12em] text-white"
          >
            LLM Prompt &amp; Response
          </h2>
          <p className="mt-0.5 text-xs text-mute">
            What SkyWatch sends to Gemini on each call and what comes back. The
            system instruction is shown once; later prompts show only the
            messages added since the previous call.
          </p>
        </div>
        <div role="group" aria-label="Text format" className="flex">
          {(['readable', 'exact'] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => setView(v)}
              className={`btn min-h-7 px-2.5 font-mono text-[11px] uppercase tracking-[0.12em] ${
                view === v ? 'border-beam text-white' : 'text-mute'
              }`}
            >
              {v === 'readable' ? 'Readable' : 'Exact text'}
            </button>
          ))}
        </div>
      </div>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        role="region"
        aria-label="LLM calls"
        tabIndex={0}
        className="mt-3 max-h-[32rem] space-y-3 overflow-auto pr-1"
      >
        {numbered.map(({ c, n }) => (
          <CallCard key={c.callId} call={c} index={n} status={status} view={view} />
        ))}
      </div>
    </section>
  );
}
