/**
 * SkyWatch header live strip — framework-agnostic Web Components.
 *
 *   <skywatch-brand-live>  orbiting logo + "skywatch / MISSION CONTROL"
 *                          + TRACKING ping + mini ground track + position readout
 *   <skywatch-utc-clock>   UTC clock, ticks every second
 *
 * Works in plain HTML, React, Vue, Svelte, etc. Load this file once
 * (as a module or a classic script) before the elements render.
 *
 * DATA
 *   By default the strip waits for real data. Push positions with:
 *     document.querySelector('skywatch-brand-live')
 *       .update({ lat: 14.83, lon: 134.43, altKm: 416.9,
 *                 epoch: '2026-12-19T03:01:34Z' });
 *   lat/lon in decimal degrees (N/E positive), altKm in kilometres.
 *   epoch (optional) is the TLE epoch the position was calculated from.
 *   The readout then shows its age ("TLE 11 h old"), amber after 3 days.
 *
 *   The badge reads TRACKING, not LIVE: positions are calculated from
 *   orbit data (a TLE), not received from the satellite.
 *
 *   If no update arrives within `stale-after` seconds (default 15), the
 *   badge turns grey and reads STALE, so the UI never claims to be
 *   tracking when it is not.
 *
 *   Add the `simulate` attribute for a demo: positions come from a rough
 *   formula (NOT the real ISS) and the badge reads SIM instead of TRACKING.
 *
 * ATTRIBUTES (skywatch-brand-live)
 *   satellite    label in the readout             default "ISS"
 *   simulate     boolean; demo positions + SIM badge
 *   stale-after  seconds without update → STALE   default 15
 *   brand-only   boolean; hide badge, track and readout (no data source)
 *
 * HOME LINK
 *   The logo + name is a link (part="brand", href "./"). Host pages can
 *   intercept its click, e.g. to return to their home view without a reload.
 *
 * MOTION
 *   All CSS animation stops under prefers-reduced-motion: reduce.
 *   The readout and clock keep updating (they are data, not decoration).
 *   Browsers without CSS offset-path (very old) hide the two moving dots.
 *
 * FONTS
 *   Expects "IBM Plex Mono" to be loaded by the page; falls back to the
 *   system monospace font otherwise.
 */
(() => {
  'use strict';

  const ORBIT_PATH = 'M 3 20 A 17 6.5 0 1 1 37 20 A 17 6.5 0 1 1 3 20';

  // Decorative ground track: one sine period across 132 x 28 px.
  const TRACK_PATH = (() => {
    const pts = [];
    for (let x = 2; x <= 130; x += 2) {
      const y = 14 - 9 * Math.sin((2 * Math.PI * (x - 2)) / 96);
      pts.push(`${x} ${y.toFixed(1)}`);
    }
    return 'M ' + pts.join(' L ');
  })();

  const pad2 = (n) => String(n).padStart(2, '0');

  const fmtLat = (lat) => `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}`;
  const fmtLon = (lon) => `${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;

  const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

  const AGED_MS = 3 * 86400000; // TLE older than this: accuracy is noticeably worse

  /** "45 min", "11 h", "4 d". */
  function fmtAge(ms) {
    const min = Math.max(0, Math.floor(ms / 60000));
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    return h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`;
  }

  /** Demo-only position. Rough ISS-like motion; not a real propagation. */
  function simulatedPosition(nowMs) {
    const t = nowMs / 1000;
    const ph = (2 * Math.PI * t) / 5560;              // ~92.7 min orbit
    const lat = 51.6 * Math.sin(ph);                  // ISS inclination
    const lon = ((((t * 360) / 5560 - (t * 360) / 86164) % 360) + 360) % 360 - 180;
    const altKm = 418 + 2 * Math.sin(ph * 2);
    return { lat, lon, altKm };
  }

  const BRAND_CSS = `
    :host {
      --sw-amber: #E0A458;
      --sw-amber-dark: #B07A3A;
      --sw-text: #93A1A1;
      --sw-text-hi: #EEE8D5;
      --sw-line: #0D4654;
      --sw-track: #3E6A74;
      --sw-equator: #2F5964;
      --sw-orbit: #5E7F86;
      --sw-moon: #FDF6E3;
      --sw-stale: #839496;
      --sw-warn: #E8803E;
      --sw-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      display: inline-flex;
      align-items: center;
      gap: 12px;
      font-family: var(--sw-mono);
      color: var(--sw-text);
    }
    .brand { display: flex; align-items: center; gap: 12px; color: inherit; text-decoration: none; }
    .brand:hover .name strong { color: var(--sw-amber); }
    .brand:focus-visible { outline: 2px solid var(--sw-amber); outline-offset: 4px; }
    .logo { position: relative; width: 40px; height: 40px; transform: rotate(-20deg); flex: none; }
    .logo svg { position: absolute; inset: 0; z-index: 0; }
    .planet {
      position: absolute; left: 13px; top: 13px; width: 14px; height: 14px;
      border-radius: 50%; background: var(--sw-amber);
      box-shadow: inset -3px -2px 0 var(--sw-amber-dark); z-index: 2;
    }
    .moon {
      position: absolute; left: 0; top: 0; width: 5px; height: 5px; border-radius: 50%;
      background: var(--sw-moon);
      offset-path: path('${ORBIT_PATH}'); offset-rotate: 0deg; offset-anchor: center;
      z-index: 3; animation: sw-orbit 6s linear infinite;
    }
    /* First half of the path is the far side: go behind the planet. */
    @keyframes sw-orbit {
      0%    { offset-distance: 0%;   z-index: 1; }
      49.9% { z-index: 1; }
      50%   { z-index: 3; }
      100%  { offset-distance: 100%; z-index: 3; }
    }
    .name { display: flex; flex-direction: column; line-height: 1.15; }
    .name strong { font-size: 15px; font-weight: 600; color: var(--sw-text-hi); }
    .name span { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; }

    .live {
      display: flex; align-items: center; gap: 12px;
      margin-left: 10px; padding-left: 16px; border-left: 1px solid var(--sw-line);
    }
    .badge {
      display: flex; align-items: center; gap: 7px;
      font-size: 11.5px; font-weight: 600; letter-spacing: 0.12em; color: var(--sw-amber);
    }
    .dot { position: relative; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
    .dot::after {
      content: ''; position: absolute; inset: 0; border-radius: 50%;
      background: currentColor; opacity: 0;
      animation: sw-ping 1.8s ease-out infinite;
    }
    @keyframes sw-ping { from { transform: scale(1); opacity: .7; } to { transform: scale(3.2); opacity: 0; } }
    :host([data-state="stale"]) .badge,
    :host([data-state="waiting"]) .badge { color: var(--sw-stale); }
    :host([data-state="stale"]) .dot::after,
    :host([data-state="waiting"]) .dot::after { animation: none; }

    .track { position: relative; width: 132px; height: 28px; flex: none; }
    .track svg { position: absolute; inset: 0; }
    .trail { animation: sw-trail 14s linear infinite; }
    @keyframes sw-trail { from { stroke-dashoffset: 12; } to { stroke-dashoffset: -88; } }
    .sat {
      position: absolute; left: 0; top: 0; width: 6px; height: 6px; border-radius: 50%;
      background: var(--sw-amber);
      offset-path: path('${TRACK_PATH}'); offset-rotate: 0deg; offset-anchor: center;
      animation: sw-track 14s linear infinite;
    }
    @keyframes sw-track { to { offset-distance: 100%; } }
    :host([data-state="stale"]) .sat, :host([data-state="stale"]) .trail,
    :host([data-state="waiting"]) .sat, :host([data-state="waiting"]) .trail { animation-play-state: paused; }

    .readout { font-size: 12.5px; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .readout b { font-weight: 400; color: var(--sw-text-hi); }
    .age { cursor: help; }
    .age.aged { color: var(--sw-warn); }

    @supports not (offset-path: path('M 0 0')) { .moon, .sat { display: none; } }
    @media (prefers-reduced-motion: reduce) {
      .moon, .dot::after, .sat, .trail { animation: none; }
    }
    :host([brand-only]) .live { display: none; }
    /* Narrow screens: keep brand + badge, drop the decorative track, and
       wrap the readout under the brand instead of widening the page. */
    @media (max-width: 720px) {
      .track { display: none; }
      :host { max-width: 100%; flex-wrap: wrap; row-gap: 6px; }
      .live { flex-wrap: wrap; row-gap: 4px; margin-left: 0; padding-left: 0; border-left: 0; }
      .readout { white-space: normal; }
      .pos, .age { white-space: nowrap; }
    }
    /* Too narrow for the position and its age on one line */
    @media (max-width: 359px) {
      .pos, .age { white-space: normal; }
    }
  `;

  const BRAND_HTML = `
    <a class="brand" part="brand" href="./" title="Back to Mission Control">
      <div class="logo" aria-hidden="true">
        <svg width="40" height="40" viewBox="0 0 40 40">
          <ellipse cx="20" cy="20" rx="17" ry="6.5" fill="none" stroke="var(--sw-orbit)" stroke-width="1"></ellipse>
        </svg>
        <div class="planet"></div>
        <div class="moon"></div>
      </div>
      <div class="name"><strong>skywatch</strong><span>mission control</span></div>
    </a>
    <div class="live">
      <span class="badge"><span class="dot" aria-hidden="true"></span><span class="badge-text">TRACKING</span></span>
      <div class="track" aria-hidden="true">
        <svg width="132" height="28" viewBox="0 0 132 28">
          <line x1="0" y1="14" x2="132" y2="14" stroke="var(--sw-equator)" stroke-dasharray="2 3"></line>
          <path d="${TRACK_PATH}" fill="none" stroke="var(--sw-track)" stroke-width="1.2"></path>
          <path class="trail" d="${TRACK_PATH}" pathLength="100" fill="none" stroke="var(--sw-amber)"
                stroke-width="2" stroke-linecap="round" stroke-dasharray="12 200" stroke-dashoffset="12" opacity="0.75"></path>
        </svg>
        <div class="sat"></div>
      </div>
      <span class="readout"><b class="sat-name">ISS</b> <span class="pos">— waiting for data</span><span class="age"></span></span>
    </div>
  `;

  class SkywatchBrandLive extends HTMLElement {
    static get observedAttributes() { return ['satellite', 'simulate', 'stale-after']; }

    constructor() {
      super();
      this._root = this.attachShadow({ mode: 'open' });
      this._root.innerHTML = `<style>${BRAND_CSS}</style>${BRAND_HTML}`;
      this._els = {
        badgeText: this._root.querySelector('.badge-text'),
        satName: this._root.querySelector('.sat-name'),
        pos: this._root.querySelector('.pos'),
        age: this._root.querySelector('.age'),
      };
      this._epochMs = null;
      this._timer = null;
      this._lastUpdateMs = 0;
      this._hasData = false;
    }

    connectedCallback() {
      this._syncName();
      this._setState(this.hasAttribute('simulate') ? 'sim' : 'waiting');
      this._tick();
      this._timer = window.setInterval(() => this._tick(), 1000);
    }

    disconnectedCallback() {
      window.clearInterval(this._timer);
      this._timer = null;
    }

    attributeChangedCallback(name) {
      if (name === 'satellite') this._syncName();
      if (name === 'simulate' && this.isConnected) {
        this._hasData = false;
        this._epochMs = null;
        this._renderAge();
        this._setState(this.hasAttribute('simulate') ? 'sim' : 'waiting');
        this._tick();
      }
    }

    /** Push a real position. Invalid input is ignored (and logged once). */
    update(pos) {
      if (!pos || !isFiniteNum(pos.lat) || !isFiniteNum(pos.lon) || !isFiniteNum(pos.altKm)
          || Math.abs(pos.lat) > 90 || Math.abs(pos.lon) > 180 || pos.altKm < 0) {
        if (!this._warned) {
          console.warn('[skywatch-brand-live] update() ignored invalid position:', pos);
          this._warned = true;
        }
        return;
      }
      if (this.hasAttribute('simulate')) return; // demo mode ignores real data
      const epochMs = pos.epoch == null ? NaN : new Date(pos.epoch).getTime();
      this._epochMs = Number.isFinite(epochMs) ? epochMs : null;
      this._render(pos);
      this._renderAge();
      this._lastUpdateMs = Date.now();
      this._hasData = true;
      this._setState('tracking');
    }

    get staleAfterMs() {
      const v = Number(this.getAttribute('stale-after'));
      return (Number.isFinite(v) && v > 0 ? v : 15) * 1000;
    }

    _tick() {
      if (this.hasAttribute('simulate')) {
        this._render(simulatedPosition(Date.now()));
        return;
      }
      if (this._hasData && Date.now() - this._lastUpdateMs > this.staleAfterMs) {
        this._setState('stale');
      }
      this._renderAge();
    }

    _renderAge() {
      const el = this._els.age;
      if (this._epochMs === null || this.hasAttribute('simulate')) {
        el.textContent = '';
        el.removeAttribute('title');
        el.classList.remove('aged');
        return;
      }
      const ageMs = Date.now() - this._epochMs;
      const epoch = new Date(this._epochMs).toISOString().slice(0, 16).replace('T', ' ');
      el.textContent = ` · TLE ${fmtAge(ageMs)} old`;
      el.classList.toggle('aged', ageMs > AGED_MS);
      el.title = `Orbit data (TLE) epoch ${epoch} UTC. Positions are calculated from it; `
        + (ageMs > AGED_MS ? 'it is over 3 days old, so expect errors of many km.'
                           : 'accuracy drops as it ages.');
    }

    _render({ lat, lon, altKm }) {
      this._els.pos.textContent = `${fmtLat(lat)} ${fmtLon(lon)} · ${altKm.toFixed(1)} km`;
    }

    _syncName() {
      this._els.satName.textContent = this.getAttribute('satellite') || 'ISS';
    }

    _setState(state) {
      if (this.dataset.state === state) return;
      this.dataset.state = state; // tracking | stale | waiting | sim
      this._els.badgeText.textContent =
        state === 'sim' ? 'SIM' : state === 'stale' ? 'STALE' : state === 'waiting' ? 'WAIT' : 'TRACKING';
    }
  }

  class SkywatchUtcClock extends HTMLElement {
    constructor() {
      super();
      this._root = this.attachShadow({ mode: 'open' });
      this._root.innerHTML = `
        <style>
          :host {
            display: inline-flex; align-items: center; white-space: nowrap;
            font-family: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
            font-size: 13px; color: #EEE8D5; font-variant-numeric: tabular-nums;
          }
          span { color: #93A1A1; margin-right: 6px; }
        </style>
        <span>UTC</span><time></time>`;
      this._time = this._root.querySelector('time');
      this._timer = null;
    }

    connectedCallback() {
      this._render();
      // Align ticks to the second boundary so the display never lags ~1 s.
      const delay = 1000 - (Date.now() % 1000);
      this._timer = window.setTimeout(() => {
        this._render();
        this._timer = window.setInterval(() => this._render(), 1000);
      }, delay);
    }

    disconnectedCallback() {
      window.clearTimeout(this._timer);
      window.clearInterval(this._timer);
      this._timer = null;
    }

    _render() {
      const d = new Date();
      const hms = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
      this._time.textContent = hms;
      this._time.setAttribute('datetime', d.toISOString());
    }
  }

  if (!customElements.get('skywatch-brand-live')) customElements.define('skywatch-brand-live', SkywatchBrandLive);
  if (!customElements.get('skywatch-utc-clock')) customElements.define('skywatch-utc-clock', SkywatchUtcClock);
})();
