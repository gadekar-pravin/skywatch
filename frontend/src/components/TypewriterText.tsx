import { useEffect, useState } from 'react';
import { usePrefersReducedMotion } from './explainer/motion';

export type TypeSegment = { text: string; className?: string };

const CHARS_PER_SECOND = 28;
const CURSOR_LINGER_MS = 2500; // the cursor blinks this long after the last letter, then hides

/** Types a line out letter by letter with a block cursor, then rests.
 *  Letters not yet typed are laid out in transparent ink, so the line never
 *  reflows or changes height while it types. Screen readers get the whole
 *  line at once. Once typed, the line pulses gently (.type-pulse). Restarts
 *  when the text changes; under prefers-reduced-motion the full line shows at
 *  once, still, with no cursor. */
export function TypewriterText({
  segments,
  className = '',
}: {
  segments: TypeSegment[];
  className?: string;
}) {
  const reduced = usePrefersReducedMotion();
  const full = segments.map((s) => s.text).join('');
  // Progress is stored with the text it belongs to, so new text starts at 0
  const [typed, setTyped] = useState({ text: full, count: 0, cursor: true });

  useEffect(() => {
    if (reduced) return;
    const start = performance.now();
    let raf = 0;
    let hide = 0;
    const step = (now: number) => {
      const count = Math.min(full.length, Math.floor(((now - start) / 1000) * CHARS_PER_SECOND));
      setTyped({ text: full, count, cursor: true });
      if (count < full.length) raf = window.requestAnimationFrame(step);
      else hide = window.setTimeout(() => setTyped({ text: full, count, cursor: false }), CURSOR_LINGER_MS);
    };
    raf = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(hide);
    };
  }, [full, reduced]);

  const current = typed.text === full;
  const shown = reduced ? full.length : current ? typed.count : 0;
  const showCursor = !reduced && (!current || typed.cursor);

  let offset = 0;
  let cursorPlaced = false;
  const parts = segments.map((s, i) => {
    const start = offset;
    offset += s.text.length;
    const cut = Math.max(0, Math.min(s.text.length, shown - start));
    // The cursor goes after the last typed letter: in the first segment not
    // fully typed, or at the end of the last one once everything is typed
    const cursorHere =
      showCursor && !cursorPlaced && (cut < s.text.length || i === segments.length - 1);
    if (cursorHere) cursorPlaced = true;
    return (
      <span key={i} className={s.className}>
        {s.text.slice(0, cut)}
        {cursorHere && (
          // Plain inline wrapper: an inline-block here would add a line-break
          // opportunity mid-word and make words at line ends jump
          <span className="relative">
            <span className="blink absolute left-0 top-0 h-[1em] w-[0.5em] bg-beam/80" />
          </span>
        )}
        {cut < s.text.length && <span style={{ color: 'transparent' }}>{s.text.slice(cut)}</span>}
      </span>
    );
  });

  return (
    <p className={className}>
      <span className="sr-only">{full}</span>
      <span aria-hidden="true" className={shown === full.length ? 'type-pulse' : undefined}>
        {parts}
      </span>
    </p>
  );
}
