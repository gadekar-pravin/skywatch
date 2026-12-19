import { createContext, useContext, useEffect, useRef, useState } from 'react';

/** True when the reader pressed "Pause motion" on the How It Works page. */
export const MotionPausedContext = createContext(false);

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(query).matches
  );
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

export function usePrefersReducedMotion(): boolean {
  return useMediaQuery('(prefers-reduced-motion: reduce)');
}

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(
    () => typeof document === 'undefined' || !document.hidden
  );
  useEffect(() => {
    const onChange = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}

/** Whether one ambient visual should be moving: on screen, tab visible, not
 *  paused by the reader, and motion not reduced by the OS. Put `ref` and
 *  `data-run={running}` on the visual's root; CSS pauses every animation
 *  inside a root with data-run="false". */
export function useAmbient<T extends Element>() {
  const ref = useRef<T | null>(null);
  const [onScreen, setOnScreen] = useState(true);
  const paused = useContext(MotionPausedContext);
  const reduced = usePrefersReducedMotion();
  const pageVisible = usePageVisible();

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      ([entry]) => setOnScreen(entry.isIntersecting),
      { rootMargin: '80px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return {
    ref,
    reduced,
    running: onScreen && pageVisible && !paused && !reduced,
  };
}

/** Steps through `durations` (ms per step) in a loop while `running`.
 *  Holds its place when paused, and shows `restStep` (the step that tells
 *  the whole story) when motion is reduced. */
export function useStepClock(
  durations: readonly number[],
  running: boolean,
  reduced: boolean,
  restStep = durations.length - 1
): number {
  return useStepTicks(durations, running, reduced, restStep).step;
}

/** useStepClock, plus `tick`: steps taken so far, never wrapping. Lets a
 *  visual keep turning one way across loops (e.g. a rotation angle). */
export function useStepTicks(
  durations: readonly number[],
  running: boolean,
  reduced: boolean,
  restStep = durations.length - 1
): { step: number; tick: number } {
  const [tick, setTick] = useState(0);
  const step = tick % durations.length;
  useEffect(() => {
    if (!running) return;
    const id = window.setTimeout(() => setTick((t) => t + 1), durations[step]);
    return () => window.clearTimeout(id);
  }, [running, tick, step, durations]);
  return reduced ? { step: restStep, tick: restStep } : { step, tick };
}
