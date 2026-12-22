import { useEffect, useRef } from 'react';
import { usePrefersReducedMotion } from './explainer/motion';

/* Dim drifting starfield on the page backdrop. The canvas is fixed behind all
   content: sharp in the gaps, blurred through the frosted panels. Stars stay
   small so text that sits straight on the page stays readable. */

const MAX_STARS = 140;
const AREA_PER_STAR = 8000; // px² of viewport per star, before the cap
const MAX_DPR = 2;
const FRAME_MS = 1000 / 30; // a slow drift needs no more than 30 fps

// Mostly pale stars, with a few in the beam and brand accents
const COLORS = ['#eee8d5', '#eee8d5', '#eee8d5', '#eee8d5', '#eee8d5', '#eee8d5', '#4aa3e0', '#4aa3e0', '#c99a1a'];

type Star = {
  x: number; // px, viewport space
  y: number;
  r: number; // radius in px
  alpha: number; // base opacity
  speed: number; // drift in px/s; larger stars drift faster, for depth
  phase: number; // twinkle offset
  rate: number; // twinkle speed, rad/s
  color: string;
};

function makeStars(width: number, height: number): Star[] {
  const count = Math.min(MAX_STARS, Math.round((width * height) / AREA_PER_STAR));
  return Array.from({ length: count }, () => {
    const r = 0.8 + Math.random() ** 2 * 1.4;
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      r,
      alpha: 0.5 + Math.random() * 0.45,
      speed: 1.5 + r * 3,
      phase: Math.random() * Math.PI * 2,
      rate: 0.4 + Math.random() * 1.2,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
    };
  });
}

/* Now and then a small rocket or spaceship crosses the sky. Like the stars,
   it is sharp in the gaps and a soft glow behind the frosted panels. */

const LAUNCH_GAP_S: [number, number] = [5, 12]; // seconds between launches
const FIRST_LAUNCH_S: [number, number] = [2, 4];
const MAX_CRAFT = 2;
const CRAFT_FRAME_MS = 1000 / 60; // smoother motion while a craft is flying
const CRAFT_ALPHA = 0.9;
// px past the edge where a craft starts and is removed; covers the longest
// trail (7 × the largest size), so trails leave the screen before the craft goes
const OFFSCREEN = 140;

type Craft = {
  kind: 'rocket' | 'ship';
  x: number;
  y: number;
  vx: number; // px/s
  vy: number;
  angle: number; // heading, radians; the drawings point along +x
  size: number; // px, about half the craft's length
};

const between = ([lo, hi]: [number, number]) => lo + Math.random() * (hi - lo);

function makeCraft(width: number, height: number): Craft {
  const kind = Math.random() < 0.55 ? 'rocket' : 'ship';
  const fromLeft = Math.random() < 0.5;
  // Fly across, tilted up to ~25° either way; rockets lean upward
  const tilt = (Math.random() - 0.5) * 0.9 - (kind === 'rocket' ? 0.2 : 0);
  const angle = fromLeft ? tilt : Math.PI - tilt;
  const speed = kind === 'rocket' ? between([70, 110]) : between([100, 160]);
  return {
    kind,
    x: fromLeft ? -OFFSCREEN / 2 : width + OFFSCREEN / 2,
    y: height * between([0.15, 0.9]),
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    angle,
    size: kind === 'rocket' ? between([11, 15]) : between([9, 13]),
  };
}

function fillPath(ctx: CanvasRenderingContext2D, fill: string | CanvasGradient, points: [number, number][]) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fill();
}

function drawRocket(ctx: CanvasRenderingContext2D, s: number, t: number) {
  const trail = ctx.createLinearGradient(-s, 0, -s * 7, 0);
  trail.addColorStop(0, 'rgba(232, 128, 62, 0.55)');
  trail.addColorStop(1, 'rgba(232, 128, 62, 0)');
  fillPath(ctx, trail, [[-s, -s * 0.18], [-s * 7, 0], [-s, s * 0.18]]);
  // Flickering flame
  const flame = s * (0.9 + 0.3 * Math.sin(t * 40) + 0.15 * Math.random());
  fillPath(ctx, '#e0b43a', [[-s * 0.9, -s * 0.22], [-s * 0.9 - flame, 0], [-s * 0.9, s * 0.22]]);
  // Fins
  fillPath(ctx, '#e8803e', [[-s * 0.35, -s * 0.25], [-s, -s * 0.62], [-s * 0.95, -s * 0.25]]);
  fillPath(ctx, '#e8803e', [[-s * 0.35, s * 0.25], [-s, s * 0.62], [-s * 0.95, s * 0.25]]);
  // Body with a rounded nose
  ctx.fillStyle = '#eee8d5';
  ctx.beginPath();
  ctx.moveTo(s * 1.1, 0);
  ctx.quadraticCurveTo(s * 0.7, -s * 0.32, s * 0.2, -s * 0.3);
  ctx.lineTo(-s * 0.95, -s * 0.26);
  ctx.lineTo(-s * 0.95, s * 0.26);
  ctx.lineTo(s * 0.2, s * 0.3);
  ctx.quadraticCurveTo(s * 0.7, s * 0.32, s * 1.1, 0);
  ctx.fill();
  // Porthole
  ctx.fillStyle = '#4aa3e0';
  ctx.beginPath();
  ctx.arc(s * 0.25, 0, s * 0.13, 0, Math.PI * 2);
  ctx.fill();
}

function drawShip(ctx: CanvasRenderingContext2D, s: number, t: number) {
  // Twin blue engine trails
  const trail = ctx.createLinearGradient(-s * 0.5, 0, -s * 6, 0);
  trail.addColorStop(0, 'rgba(74, 163, 224, 0.5)');
  trail.addColorStop(1, 'rgba(74, 163, 224, 0)');
  for (const y of [-s * 0.28, s * 0.28]) {
    fillPath(ctx, trail, [[-s * 0.5, y - s * 0.1], [-s * 6, y], [-s * 0.5, y + s * 0.1]]);
  }
  // Dart-shaped hull
  fillPath(ctx, '#c3cbc6', [[s * 1.2, 0], [-s * 0.7, -s * 0.7], [-s * 0.4, 0], [-s * 0.7, s * 0.7]]);
  // Cockpit
  ctx.fillStyle = '#4aa3e0';
  ctx.beginPath();
  ctx.ellipse(s * 0.35, 0, s * 0.28, s * 0.12, 0, 0, Math.PI * 2);
  ctx.fill();
  // Pulsing engine glows on the wing edges
  ctx.globalAlpha = CRAFT_ALPHA * (0.7 + 0.3 * Math.sin(t * 12));
  ctx.fillStyle = '#cdeaff';
  for (const y of [-s * 0.28, s * 0.28]) {
    ctx.beginPath();
    ctx.arc(-s * 0.52, y, s * 0.13, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** `paused` holds the stars still and stops launches, like reduced motion. */
export function Starfield({ paused = false }: { paused?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Kept across effect re-runs (pause / resume) so the sky doesn't jump
  const skyRef = useRef<{ width: number; height: number; stars: Star[] } | null>(null);
  const still = usePrefersReducedMotion() || paused;

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    let width = 0;
    let height = 0;
    let stars: Star[] = [];
    let crafts: Craft[] = []; // stays empty while still

    const draw = (t: number) => {
      ctx.clearRect(0, 0, width, height);
      for (const s of stars) {
        const twinkle = still ? 1 : 0.65 + 0.35 * Math.sin(t * s.rate + s.phase);
        ctx.globalAlpha = s.alpha * twinkle;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      for (const c of crafts) {
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.angle);
        ctx.globalAlpha = CRAFT_ALPHA;
        if (c.kind === 'rocket') drawRocket(ctx, c.size, t);
        else drawShip(ctx, c.size, t);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      let sky = skyRef.current;
      // New stars only when the width changes: phones resize the height as
      // the address bar shows and hides, and the drift refills new space
      if (!sky || sky.width !== width) {
        sky = { width, height, stars: makeStars(width, height) };
        skyRef.current = sky;
      }
      stars = sky.stars;
      draw(performance.now() / 1000);
    };

    resize();
    window.addEventListener('resize', resize);

    // Reduced motion or paused: one still frame, redrawn only on resize.
    let raf = 0;
    if (!still) {
      let last = performance.now();
      let nextLaunch = between(FIRST_LAUNCH_S);
      const tick = (now: number) => {
        raf = window.requestAnimationFrame(tick);
        const elapsed = now - last;
        // 2 ms slack so rAF timing jitter doesn't skip frames at the threshold
        if (elapsed < (crafts.length ? CRAFT_FRAME_MS : FRAME_MS) - 2) return;
        // Cap the step so a tab coming back from the background doesn't jump
        const dt = Math.min(elapsed, 100) / 1000;
        last = now;
        for (const s of stars) {
          // Drift up and slightly right; wrap at the edges
          s.x += s.speed * 0.35 * dt;
          s.y -= s.speed * dt;
          if (s.y < -2) {
            s.y = height + 2;
            s.x = Math.random() * width;
          }
          if (s.x > width + 2) s.x = -2;
        }
        nextLaunch -= dt;
        if (nextLaunch <= 0) {
          if (crafts.length < MAX_CRAFT) crafts.push(makeCraft(width, height));
          nextLaunch = between(LAUNCH_GAP_S);
        }
        for (const c of crafts) {
          c.x += c.vx * dt;
          c.y += c.vy * dt;
        }
        crafts = crafts.filter(
          (c) =>
            c.x > -OFFSCREEN && c.x < width + OFFSCREEN && c.y > -OFFSCREEN && c.y < height + OFFSCREEN
        );
        draw(now / 1000);
      };
      raf = window.requestAnimationFrame(tick);
    }

    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, [still]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 h-full w-full"
    />
  );
}
