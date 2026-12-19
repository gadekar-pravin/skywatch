import type { CSSProperties, ReactNode } from 'react';

const TOKEN =
  /("[^"]*"|'[^']*')|\b(for|in|if|not|return|def|and|or|True|False|None)\b|\b(\d+(?:\.\d+)?)\b|\b([a-z_][a-z0-9_]*)(?=\()/gi;

/** Light Python colouring: strings, keywords, numbers, calls. */
function highlight(code: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of code.matchAll(TOKEN)) {
    const i = m.index ?? 0;
    if (i > last) out.push(code.slice(last, i));
    const [text, str, kw, num, call] = m;
    const cls = str
      ? 'text-sig-ok'
      : kw
        ? 'text-sig-final-hi'
        : num
          ? 'text-brand-hi'
          : call
            ? 'text-beam'
            : '';
    out.push(
      <span key={i} className={cls}>
        {text}
      </span>
    );
    last = i + text.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

/** Splits a line into code and its "# comment" (first # outside quotes). */
function splitComment(line: string): [string, string] {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return [line.slice(0, i), line.slice(i)];
    }
  }
  return [line, ''];
}

interface CodePanelProps {
  title: string;
  lines: readonly string[];
  /** Lines lit right now (static highlight). */
  active?: ReadonlySet<number>;
  /** Per-line animated highlight: a class from explainer.css plus its timing. */
  animate?: (line: number) => { className: string; style?: CSSProperties } | null;
  /** Changing this restarts the per-line animations. */
  animKey?: string | number;
  caption?: ReactNode;
}

/** Annotated pseudo-Python beside a visual. The visual decides which lines
 *  light up, so the picture and the code move together. */
export function CodePanel({ title, lines, active, animate, animKey, caption }: CodePanelProps) {
  return (
    <figure className="m-0 flex min-w-0 flex-col border border-line bg-[#00212a]">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <span className="font-mono text-[11px] text-mute">{title}</span>
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-dim">
          pseudo-Python
        </span>
      </div>
      <pre className="m-0 flex-1 overflow-x-auto py-2.5 font-mono text-[12px] leading-[1.75]">
        <code key={animKey} className="block min-w-max">
          {lines.map((line, i) => {
            const [code, comment] = splitComment(line);
            const on = active?.has(i) ?? false;
            const anim = animate?.(i) ?? null;
            return (
              <span
                key={i}
                data-on={on}
                className={`xp-line block border-l-2 pr-4 pl-3 ${anim?.className ?? ''}`}
                style={anim?.style}
              >
                <span className="text-ink">{highlight(code)}</span>
                {comment && <span className="xp-comment italic">{comment}</span>}
                {line === '' && '\u00a0'}
              </span>
            );
          })}
        </code>
      </pre>
      {caption && (
        <figcaption className="border-t border-line px-3 py-1.5 text-[11px] leading-snug text-dim">
          {caption}
        </figcaption>
      )}
    </figure>
  );
}
