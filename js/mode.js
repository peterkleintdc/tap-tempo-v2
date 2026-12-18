/**
 * Pure metronome-domain logic: tempo clamping, mode-switch handoff math,
 * and the tap-to-set roll. No DOM, no audio — everything takes plain
 * numbers/timestamps so it is unit-testable (tests/metronome.test.js).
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
