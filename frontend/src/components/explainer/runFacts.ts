/** Facts from the recorded Pune run that the How It Works visuals draw on
 *  (logs/run_20261219_112213_caad6e.md, removed after commit 6049078; see git
 *  history). Kept in one place so every section tells the same story, and
 *  fixed so the page needs no API data. */
export const PUNE_RUN = {
  recordedOn: '19 Dec 2026',
  place: 'Pune',
  lat: '18.52° N',
  lon: '73.86° E',
  elevationM: 554,
  satellite: 'ISS (ZARYA)',
  noradId: 25544,
  tleAgeHours: 8.3,
  windowHours: 72,
  passes: 9,
  daylight: 5,
  inShadow: 4,
  qualifying: 0,
  /** Cloud cover per pass, P1-P8 (no value was recorded for P9). */
  cloudPct: [55, 62, 95, 98, 100, 98, 99, 97],
  kp: 1.0,
  maxLoopRounds: 12,
} as const;

/** A real self-correction from another recording of the same Pune question
 *  (run_20261219_120100_eb6107, step_2; never committed). */
export const ISS_AMBIGUITY = {
  query: 'ISS',
  matches: 18,
  picked: 'ISS (ZARYA)',
  noradId: 25544,
} as const;
