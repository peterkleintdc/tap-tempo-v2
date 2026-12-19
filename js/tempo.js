/**
 * Pure tempo logic for Tap Tempo v2 — no DOM, no timers, no I/O.
 *
 * All timing runs on the `performance.now()` monotonic clock (milliseconds
 * since page load). Callers pass timestamps in explicitly, which makes every
 * function here deterministic and unit-testable (see tests/tempo.test.js).
 * NEVER pass Date.now() wall-clock values into this module: wall clocks can
 * jump (NTP sync, timezone change) and would corrupt interval math.
 *
 * Tempo maths
 * -----------
 * - Live BPM is computed from a rolling window over the LAST N tap intervals
 *   (default 8), fewer while fewer taps exist. Because the window slides,
 *   early sloppy taps stop influencing the number once the musician settles
 *   into the groove — a plain "average since the first tap" (what v1 did)
 *   never recovers from a bad start.
 * - Outlier rejection: an interval that deviates more than `outlierRatio`
 *   (~30%) from the median of the current window is ignored. This kills the
 *   two classic tap-tempo failure modes: a missed tap (one huge interval)
 *   and an accidental double tap (one tiny interval). The median is only
 *   trusted when the window holds at least 4 intervals; below that it is not
 *   statistically meaningful, so we include everything rather than guess.
 *   (When in doubt, include — the spec explicitly asks for that fallback.)
 */

export const MS_PER_MINUTE = 60_000; // spelled out in a constant: bare 60000 is easy to misread

/**
 * Intervals shorter than this are assumed to be spurious *duplicate* events
 * (e.g. a pointerdown and a synthesised extra event within the same
 * millisecond), not real taps. 50 ms corresponds to ~1200 BPM, far beyond
 * anything a musician taps, so discarding these can never lose real input.
 */
export const MIN_INTERVAL_MS = 50;

/**
 * Median of an array of numbers, or null for an empty array.
 * Pure: sorts a copy, never mutates the input.
 */
export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  // Even length: average of the two middle values (the usual convention).
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Compute BPM from an array of tap timestamps (ms, monotonic clock).
 * Returns null when there are fewer than two usable taps (i.e. no interval).
 *
 * @param {number[]} taps  tap timestamps in ms, in ascending order
 * @param {{ windowIntervals?: number, outlierRatio?: number }} [options]
 * @returns {number|null}
 */
export function computeBpm(taps, { windowIntervals = 8, outlierRatio = 0.30 } = {}) {
  if (taps.length < 2) return null;

  // Keep only the taps that form the last `windowIntervals` intervals.
  // Trim before diffing so the window stays contiguous and O(N) small.
  const recent = taps.slice(-(windowIntervals + 1));

  let intervals = [];
  for (let i = 1; i < recent.length; i++) {
    const interval = recent[i] - recent[i - 1];
    if (interval >= MIN_INTERVAL_MS) intervals.push(interval);
  }
  if (intervals.length === 0) return null;

  // Outlier rejection via the median of the window (see module docs).
  if (intervals.length >= 4) {
    const med = median(intervals);
    const kept = intervals.filter((iv) => Math.abs(iv - med) <= med * outlierRatio);
    // Defensive: `kept` always contains the median itself, but never let a
    // pathological filter empty the window — including everything is the
    // safer fallback per spec.
    if (kept.length > 0) intervals = kept;
  }

  const avgInterval = intervals.reduce((sum, iv) => sum + iv, 0) / intervals.length;
  return MS_PER_MINUTE / avgInterval;
}

/**
 * Rate a |deviation| in BPM against the configured thresholds.
 * Bounds are inclusive: exactly ±green stays green ("within ±2 BPM").
 *
 * @param {number} absoluteDeviation  |bpm - reference| in BPM
 * @param {{ greenThreshold: number, yellowThreshold: number }} thresholds
 * @returns {'green'|'yellow'|'red'}
 */
export function rateDeviation(absoluteDeviation, { greenThreshold, yellowThreshold }) {
  if (absoluteDeviation <= greenThreshold) return 'green';
  if (absoluteDeviation <= yellowThreshold) return 'yellow';
  return 'red';
}

/**
 * Create the series/tempo state machine.
 *
 * A "series" is one burst of tapping. After `timeoutMs` of silence the
 * series locks: its BPM freezes and shows up in the history list. The FIRST
 * series becomes the reference; every later series is compared against it.
 *
 * The engine never touches the DOM. UI code reads `getState()` and decides
 * how to present it — which is also what will let a future metronome
 * feature reuse this module unchanged.
 *
 * Ratings are NOT stored per series; they are derived in getState() from the
 * current thresholds so that changing Settings instantly recolors history.
 *
 * @param {{
 *   timeoutMs?: number,
 *   greenThreshold?: number,
 *   yellowThreshold?: number,
 *   windowIntervals?: number,
 *   outlierRatio?: number,
 * }} options
 */
export function createTempoEngine({
  timeoutMs = 3000,
  greenThreshold = 2,
  yellowThreshold = 5,
  windowIntervals = 8,
  outlierRatio = 0.30,
} = {}) {
  /** @type {'idle'|'tapping'|'locked'} */
  let phase = 'idle';
  /** Tap timestamps of the series currently being tapped. */
  let taps = [];
  /** Locked series, oldest first: { n, bpm, deviation } — deviation null for the reference series. */
  let series = [];

  let settings = { timeoutMs, greenThreshold, yellowThreshold, windowIntervals, outlierRatio };

  function applySettings(partial = {}) {
    settings = { ...settings, ...partial };
  }

  /**
   * Register a tap at monotonic time `now` (ms).
   * A tap while idle or locked starts a new series; otherwise it joins the
   * current one.
   */
  function tap(now) {
    if (phase !== 'tapping') {
      taps = [now];
      phase = 'tapping';
    } else {
      taps.push(now);
      // Slide the window: keep at most windowIntervals+1 timestamps so old
      // taps can never distort the live BPM, however long the series gets.
      if (taps.length > settings.windowIntervals + 1) taps.shift();
    }
  }

  /**
   * Check whether the current series should lock (called from a low-frequency
   * UI timer). Doing this via tick() — not a per-tap timer — means the series
   * locks even when the user simply stops, with no input involved.
   * @returns {boolean} true if state changed (a series locked)
   */
  function tick(now) {
    if (phase !== 'tapping') return false;
    const sinceLastTap = now - taps[taps.length - 1];
    if (sinceLastTap < settings.timeoutMs) return false;
    lockCurrentSeries();
    return true;
  }

  function lockCurrentSeries() {
    const rawBpm = computeBpm(taps, settings);
    taps = [];
    // A series with a single tap has no interval, hence no BPM — discard it
    // silently instead of locking a meaningless "series".
    if (rawBpm == null || !Number.isFinite(rawBpm)) {
      phase = 'idle';
      return;
    }
    const bpm = Math.round(rawBpm); // musicians think in integer BPM
    const n = series.length + 1;
    // Only series #1 is measured free of comparison; later ones get a signed
    // deviation vs the reference (positive = faster than the reference).
    const deviation = series.length > 0 ? bpm - series[0].bpm : null;
    series.push({ n, bpm, deviation });
    phase = 'locked';
  }

  /** Reset everything: drop every series including the reference. */
  function reset() {
    taps = [];
    series = [];
    phase = 'idle';
  }

  /**
   * Restore a series list that came from getState() — { n, bpm, deviation }
   * rows (any extra fields such as `rating` are ignored; the rating is
   * derived anyway). Used to put the engine back exactly where it was
   * around measured side effects that must not eat real user data (the
   * guided tour snapshots before and restores after). An empty list means
   * "no series" → idle. Returns false for junk input and leaves the state
   * untouched in that case (same contract as setReference).
   */
  function setSeries(rows) {
    if (!Array.isArray(rows)) return false;
    const restored = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] && typeof rows[i] === 'object' ? rows[i] : {};
      const n = Math.round(Number(row.n));
      const bpm = Math.round(Number(row.bpm));
      if (!Number.isFinite(n) || n < 1 || !Number.isFinite(bpm) || bpm <= 0) return false;
      // The series were validated at creation, so a restored #n sequence
      // (1, 2, 3, ...) is expected; anything that is not exactly the next
      // index means corrupted input → reject the whole batch.
      if (n !== i + 1) return false;
      const deviation =
        row.deviation == null ? null : Math.round(Number(row.deviation));
      if (i > 0 && !Number.isFinite(deviation)) return false;
      restored.push({ n, bpm, deviation: i === 0 ? null : deviation });
    }
    series = restored;
    phase = restored.length > 0 ? 'locked' : 'idle';
    return true;
  }

  /**
   * Metronome → Tap handoff: seed a SYNTHETIC locked reference series with
   * the given BPM. After this, measured taps are deviations vs that number
   * exactly as if a human had tapped it (state: phase 'locked', series 1).
   * Returns false for nonsense input instead of corrupting the state.
   */
  function setReference(bpm) {
    const rounded = Math.round(Number(bpm));
    if (!Number.isFinite(rounded) || rounded <= 0) return false;
    taps = [];
    series = [{ n: 1, bpm: rounded, deviation: null }];
    phase = 'locked';
    return true;
  }

  /**
   * Snapshot of the current state for rendering / testing.
   * Returns fresh objects so callers cannot mutate engine internals.
   */
  function getState() {
    const rated = series.map((s) => ({
      ...s,
      rating: s.deviation == null
        ? null
        : rateDeviation(Math.abs(s.deviation), settings),
    }));
    const liveBpm = phase === 'tapping' ? computeBpm(taps, settings) : null;
    // Deviation of the series in progress, rounded like everything the UI
    // shows (so it is directly comparable with a locked series' deviation).
    // Null for the first series (no reference yet) and when not tapping.
    const liveDeviation =
      liveBpm != null && series.length > 0 ? Math.round(liveBpm) - series[0].bpm : null;

    return {
      phase,
      tapCount: taps.length,
      liveBpm,
      liveDeviation,
      referenceBpm: series.length > 0 ? series[0].bpm : null,
      lastSeries: rated.length > 0 ? rated[rated.length - 1] : null,
      series: rated,
    };
  }

  // The tour can temporarily borrow the engine even between taps.
  function snapshotSession() {
    return { series: getState().series, taps: [...taps], phase };
  }

  function restoreSession(snapshot) {
    if (!setSeries(snapshot.series)) return;
    taps = [...snapshot.taps];
    phase = snapshot.phase;
  }

  return { tap, tick, reset, setReference, setSeries, applySettings, getState, snapshotSession, restoreSession };
}
