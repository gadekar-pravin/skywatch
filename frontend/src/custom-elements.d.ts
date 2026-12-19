// JSX types for the header web components in src/vendor/skywatch-live-strip.js.
import type { DetailedHTMLProps, HTMLAttributes } from 'react';

export interface SkywatchBrandLiveElement extends HTMLElement {
  /** Push a position: degrees (N/E positive) and kilometres, plus the
   *  epoch of the TLE it was calculated from (shown as the data's age). */
  update(pos: {
    lat: number;
    lon: number;
    altKm: number;
    epoch?: string | null;
  }): void;
}

type ElementProps<E extends HTMLElement, Attrs = object> = DetailedHTMLProps<
  HTMLAttributes<E>,
  E
> &
  Attrs;

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'skywatch-brand-live': ElementProps<
        SkywatchBrandLiveElement,
        {
          satellite?: string;
          'stale-after'?: string;
          // Boolean attributes: pass '' to set, undefined to leave out.
          simulate?: '';
          'brand-only'?: '';
        }
      >;
      'skywatch-utc-clock': ElementProps<HTMLElement>;
    }
  }
}
