import type { ReactNode } from 'react';
import { useAmbient } from './motion';

/** Small looping icon (viewBox 0 0 80 48). Decorative: the text beside it
 *  carries the meaning. */
function Glyph({ children }: { children: ReactNode }) {
  const { ref, running } = useAmbient<SVGSVGElement>();
  return (
    <svg
      ref={ref}
      data-run={running}
      viewBox="0 0 80 48"
      aria-hidden="true"
      className="xp-vis h-12 w-20 shrink-0 border border-line/70 bg-panel"
    >
      {children}
    </svg>
  );
}

const SPIN_AROUND_CENTER = { transformBox: 'fill-box', transformOrigin: 'center' } as const;

/* ---------- Section 2 cards ---------- */

function ShadowGlyph() {
  return (
    <Glyph>
      <rect x="40" y="14" width="40" height="20" fill="#000d11" fillOpacity="0.7" />
      <circle cx="40" cy="24" r="10" fill="#06303a" />
      <path d="M 40 14 A 10 10 0 0 0 40 34 Z" fill="#2a80a0" />
      <g transform="translate(40 24)">
        <g className="xp-spin-slow" style={SPIN_AROUND_CENTER}>
          <circle r="17" fill="none" stroke="var(--color-beam)" strokeOpacity="0.5" strokeDasharray="2 3" />
          <circle cx="0" cy="-17" r="2.6" fill="#f3d27a" />
        </g>
      </g>
      {[10, 20, 28, 38].map((y) => (
        <line key={y} x1="2" y1={y} x2="24" y2={y} stroke="#e0b43a" strokeOpacity="0.5" strokeDasharray="3 4" className="xp-rays" />
      ))}
    </Glyph>
  );
}

function LiveDataGlyph() {
  return (
    <Glyph>
      <g transform="translate(20 24)">
        <g className="xp-spin" style={SPIN_AROUND_CENTER}>
          <circle r="11" fill="none" stroke="none" />
          <path d="M -10 -3 A 10.5 10.5 0 0 1 8 -7" fill="none" stroke="var(--color-sig-fix)" strokeWidth="2" />
          <path d="M 10 3 A 10.5 10.5 0 0 1 -8 7" fill="none" stroke="var(--color-sig-fix)" strokeWidth="2" />
          <path d="M 8 -7 l 1 -5 M 8 -7 l -5 -1" stroke="var(--color-sig-fix)" strokeWidth="2" />
          <path d="M -8 7 l -1 5 M -8 7 l 5 1" stroke="var(--color-sig-fix)" strokeWidth="2" />
        </g>
      </g>
      {[55, 62, 95, 98, 100].map((p, i) => (
        <rect key={i} x={40 + i * 7} y={40 - p * 0.28} width="4.5" height={p * 0.28} fill="var(--color-mute)" fillOpacity="0.7" />
      ))}
    </Glyph>
  );
}

function PersistGlyph() {
  return (
    <Glyph>
      <g className="xp-breathe">
        <rect x="6" y="12" width="26" height="16" rx="3" fill="none" stroke="var(--color-dim)" />
        <path d="M 12 28 L 10 34 L 18 28" fill="none" stroke="var(--color-dim)" />
      </g>
      <circle cx="56" cy="23" r="12" fill="none" stroke="var(--color-sig-ok)" className="xp-ping" />
      <path d="M 49 29 Q 49 15 56 14 Q 63 15 63 29 L 65 32 H 47 Z" fill="none" stroke="var(--color-sig-ok)" strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx="56" cy="35" r="1.8" fill="var(--color-sig-ok)" />
    </Glyph>
  );
}

export const WHY_GLYPHS: readonly (() => ReactNode)[] = [ShadowGlyph, LiveDataGlyph, PersistGlyph];

/* ---------- Section 5 presets ---------- */

function ChainGlyph() {
  const xs = [10, 25, 40, 55, 70];
  return (
    <Glyph>
      <path
        d={`M ${xs[0]} 24 L ${xs[4]} 24`}
        stroke="var(--color-beam)"
        strokeWidth="2"
        pathLength={100}
        strokeDasharray="100"
        className="xp-glyph-draw"
      />
      {xs.map((x, i) => (
        <circle key={x} cx={x} cy="24" r="4.5" fill="var(--color-panel)" stroke={i === 4 ? 'var(--color-sig-final)' : 'var(--color-beam)'} strokeWidth="1.6" />
      ))}
    </Glyph>
  );
}

function DopplerGlyph() {
  return (
    <Glyph>
      <line x1="4" y1="24" x2="76" y2="24" stroke="var(--color-edge)" strokeDasharray="2 3" />
      <path
        d="M 6 10 C 30 10, 34 12, 40 24 S 50 38, 74 38"
        fill="none"
        stroke="var(--color-sig-fix)"
        strokeWidth="2"
        pathLength={100}
        strokeDasharray="100"
        className="xp-glyph-draw"
      />
    </Glyph>
  );
}

function FilterGlyph() {
  return (
    <Glyph>
      <path d="M 18 8 H 62 L 44 28 V 40 H 36 V 28 Z" fill="none" stroke="var(--color-sig-warn)" strokeWidth="1.5" strokeLinejoin="round" />
      {[28, 40, 52].map((x, i) => (
        <circle key={x} cx={x} cy="4" r="2.4" fill="var(--color-mute)" className="xp-twinkle" style={{ animationDelay: `${i * 0.6}s` }} />
      ))}
      <text x="72" y="44" textAnchor="end" fontSize="10" fontWeight="700" fill="var(--color-sig-warn)">0</text>
    </Glyph>
  );
}

function AlertRetryGlyph() {
  return (
    <Glyph>
      <path d="M 14 34 A 12 12 0 1 1 26 38" fill="none" stroke="var(--color-sig-fix)" strokeWidth="1.6" />
      <path d="M 26 38 l -5 -3 M 26 38 l -2 5" stroke="var(--color-sig-fix)" strokeWidth="1.6" />
      <circle cx="56" cy="23" r="11" fill="none" stroke="var(--color-sig-ok)" className="xp-ping" />
      <path d="M 49 29 Q 49 15 56 14 Q 63 15 63 29 L 65 32 H 47 Z" fill="none" stroke="var(--color-sig-ok)" strokeWidth="1.5" strokeLinejoin="round" />
    </Glyph>
  );
}

function OrbitGlyph() {
  return (
    <Glyph>
      <circle cx="40" cy="24" r="7" fill="#1f6c84" />
      <g transform="translate(40 24)">
        <g className="xp-spin-slow" style={SPIN_AROUND_CENTER}>
          <circle r="16" fill="none" stroke="var(--color-beam)" strokeOpacity="0.5" strokeDasharray="2 3" />
          <circle cx="16" cy="0" r="2.6" fill="#f3d27a" />
        </g>
      </g>
    </Glyph>
  );
}

const PRESET_GLYPHS: Record<string, () => ReactNode> = {
  'iss-optical-pune': ChainGlyph,
  'iss-radio-doppler': DopplerGlyph,
  'strict-cloud-recovery': FilterGlyph,
  'pass-countdown-alert': AlertRetryGlyph,
};

export function PresetGlyph({ presetId }: { presetId: string }) {
  const G = PRESET_GLYPHS[presetId] ?? OrbitGlyph;
  return <G />;
}
