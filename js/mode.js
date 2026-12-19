/**
 * Pure metronome-domain logic: tempo clamping, mode-switch handoff math,
 * the tap-to-set roll, and the auto-BPM display selection (the tap->auto
 * guidance + the auto->metronome start value). No DOM, no audio, no
 * library — everything takes plain numbers/timestamps so it is
 * unit-testable (tests/metronome.test.js).
 *
 * Decisions with reasons:
 * - 30–200 BPM: lower/upper limits most usefully tap-able for musicians
 *   (30 ≈ grave ballad with pedal taps, 200 ≈ fast punk); the metronome
 *   clamps here so ANY input path (keyboard, buttons, number input,
 *   tap-to-set) can never push the beat to nonsense.
 * - Tap→Metronome prefers the measured REFERENCE series, because during
 *   rehearsal the series you just measured IS the tempo you want to click.
 *   Fallbacks: the last metronome tempo persisted earlier, else 120 —
 *   a musically neutral default.
 * - The tap-to-set roll reuses computeBpm() from tempo.js (rolling last-8
 *   windows + median outlier rejection) instead of a second, weaker
 *   implementation. "Apply after 3 taps": 1 tap carries no information
 *   and 2 taps fit inside the first interval — only from the third tap is
 *   a tempo estimate meaningful.
 * - The auto display selection keeps the LIBRARY's main value whenever
 *   there is no fresh tap tempo; with one, the nearest of candidates and
 *   the derived multiples (×½, ×2, ×⅔, ×1½) wins, ties keeping the main
 *   value — the analyzer's belief is the better single guess.
 */

import { computeBpm } from './tempo.js';

export const BPM_MIN = 30;
export const BPM_MAX = 200;
export const BPM_DEFAULT = 120;

/** Clamp any input into the legal metronome range (rounded, integral). */
export function clampBpm(value, fallback = BPM_DEFAULT) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(BPM_MAX, Math.max(BPM_MIN, Math.round(n)));
}

/**
 * Tap → Metronome handoff (pure): which BPM should the metronome load?
 * @param {{ referenceBpm?: number|null, savedBpm?: number|null }} sources
 */
export function metronomeBpmOnSwitch({ referenceBpm = null, savedBpm = null } = {}) {
  return clampBpm(referenceBpm ?? savedBpm ?? BPM_DEFAULT, BPM_DEFAULT);
}

/**
 * The tap-to-set roll. Feed tap timestamps (ms, performance.now() clock)
 * via tap(); read getBpm() after every tap; call tick(now) from the
 * regular 200 ms timer so the roll expires after 3 s of silence — the
 * same life cycle a series has in Tap mode.
 *
 * @param {{ applyAfter?: number, timeoutMs?: number, windowIntervals?: number }} options
 */
export function createTempoTapRoll({ applyAfter = 3, timeoutMs = 3000, windowIntervals = 8 } = {}) {
  let taps = [];

  function tap(now) {
    taps.push(now);
    // Slide the window exactly like the tap engine does, so slow tempo
    // turns in a long roll cannot poison the estimate either.
    if (taps.length > windowIntervals + 1) taps.shift();
  }

  /** @returns {boolean} true when the roll expired (state changed). */
  function tick(now) {
    if (taps.length > 0 && now - taps[taps.length - 1] >= timeoutMs) {
      taps = [];
      return true;
    }
    return false;
  }

  /**
   * Current tempo estimate under the "apply after 3 taps" rule; null while
   * fewer taps exist or the roll expired. Clamped to the legal range —
   * callers may apply it directly, live, to a playing metronome.
   */
  function getBpm() {
    if (taps.length < applyAfter) return null;
    return clampBpm(computeBpm(taps, { windowIntervals }) ?? BPM_DEFAULT, BPM_DEFAULT);
  }

  function reset() {
    taps = [];
  }

  function tapCount() {
    return taps.length;
  }

  return { tap, tick, getBpm, reset, tapCount };
}

/* ---- Auto-BPM display selection (pure) ----
   The auto engine (js/autoBpm.js) reports the library's tempo plus a list
   of candidate tempos. This part decides what the app DISPLAYS, and — on
   a metronome start — what the metronome preloads. Pure so a native
   Android/iOS engine can later feed the same helpers unchanged.

   The song's real tactus is as likely below as above 90 BPM, while the
   library's default analysis range is 90–180: a 60 BPM ballad arrives as
   120 with a `half` candidate (or none). So when a fresh tap tempo
   exists, the shown value is the nearest of: every library candidate AND
   the main value's derived multiples ×0.5, ×2, ×2/3, ×1.5 — even when no
   candidate matches them (spec example: auto hears 120, the player taps
   ~60 → show 60, labelled "½ via tap"). Without a fresh tap the library's
   own value is shown untouched. */

/**
 * The derived multiples the tap guidance may steer to. Order defines the
 * display labels; the exact same factors the spec names (×0.5, ×2, ×2/3,
 * ×1.5), spelled out so the "why" survives arithmetic.
 */
export const AUTO_TAP_RATIOS = [
  { ratio: 0.5, label: '½ via tap' },
  { ratio: 2, label: '2× via tap' },
  { ratio: 2 / 3, label: '⅔ via tap' },
  { ratio: 1.5, label: '1½ via tap' },
];

/** How far a displayed value may sit from an exact multiplier and still
    get that multiplier's label (±5% dwarfs the ±1 BPM display rounding
    but stays clear of the gaps between 0.5 / 0.667 / 1 / 1.5 / 2). */
const AUTO_LABEL_TOLERANCE = 0.05;

/** Human label for the relation of `bpm` to the library main `main`. */
function autoTapLabel(bpm, main) {
  const r = bpm / main;
  if (Math.abs(r - 0.5) <= AUTO_LABEL_TOLERANCE) return '½ via tap';
  if (Math.abs(r - 2) <= AUTO_LABEL_TOLERANCE) return '2× via tap';
  if (Math.abs(r - 2 / 3) <= AUTO_LABEL_TOLERANCE) return '⅔ via tap';
  if (Math.abs(r - 1.5) <= AUTO_LABEL_TOLERANCE) return '1½ via tap';
  return 'via tap';
}

/**
 * The auto BPM to display. Realtime-analyzer confidence is deliberately
 * NOT used to pick: the tap tempo is the human's claim and wins locally.
 *
 * @param {number|null} libraryBpm  the library's main tempo this round
 * @param {Array<{bpm: number, relation?: string}>|null} candidates
 *   alternate tempos from the engine (main value usually first)
 * @param {number|null} tapBpm  fresh tap tempo, or null for "no guidance"
 * @returns {{ bpm: number, viaTap: boolean, label: string|null }|null}
 *   bpm is a whole number (rounded like every displayed tempo here);
 *   null when the engine itself has no usable value
 */
export function pickAutoBpm(libraryBpm, candidates, tapBpm) {
  const main = Number(libraryBpm);
  if (!Number.isFinite(main) || main <= 0) return null;

  const tap = Number(tapBpm);
  if (!Number.isFinite(tap) || tap <= 0) {
    return { bpm: Math.round(main), viaTap: false, label: null };
  }

  // One display slot per whole BPM, library candidates first (their order
  // is the engine's confidence ranking and breaks ties), then the derived
  // multiples (which need NOT be among the candidates — spec).
  const seen = new Map();
  const note = (raw) => {
    if (!Number.isFinite(raw) || raw <= 0) return;
    const bpm = Math.round(raw);
    if (!seen.has(bpm)) seen.set(bpm, bpm);
  };
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    note(Number(candidate?.bpm));
  }
  for (const { ratio } of AUTO_TAP_RATIOS) {
    note(main * ratio);
  }

  // Nearest wins; exact ties keep the earlier entry — and the seed is the
  // library's own value, so ties land on what the analyzer believed.
  let bestBpm = Math.round(main);
  let bestDist = Math.abs(bestBpm - tap);
  for (const bpm of seen.keys()) {
    const dist = Math.abs(bpm - tap);
    if (dist < bestDist) {
      bestDist = dist;
      bestBpm = bpm;
    }
  }
  return { bpm: bestBpm, viaTap: true, label: autoTapLabel(bestBpm, main) };
}

/**
 * Is there a tap tempo fresh enough to steer the auto display? "Fresh"
 * reuses the ONE time window the app already has: the series timeout
 * (settings.timeoutMs). While tapping (≥2 taps) the live estimate leads;
 * when the series has just locked inside that same window, the locked
 * tempo speaks. Null otherwise — one lone tap carries no tempo, so the
 * auto display then ignores tapping completely.
 *
 * @param {{ phase: string, liveBpm: number|null, lastSeries?: { bpm: number }|null }} state
 *   an engine.getState() snapshot
 * @param {number|null} lastTapMs  monotonic ms of the most recent tap, if any
 * @param {number} nowMs  monotonic ms now
 * @param {number} timeoutMs  the series timeout (the app's shared window)
 * @returns {number|null}
 */
export function freshTapBpm(state, lastTapMs, nowMs, timeoutMs) {
  if (lastTapMs == null || nowMs == null) return null;
  if (nowMs - lastTapMs > timeoutMs) return null;
  if (state.phase === 'tapping') return state.liveBpm;
  if (state.phase === 'locked' && state.lastSeries) return state.lastSeries.bpm;
  return null;
}
