/**
 * Pure-function tests for the tempo logic. Zero dependencies by design —
 * the shared harness (tests/harness.js) is ~50 lines and runs everywhere:
 *
 *   node tests/tempo.test.js      (root package.json sets "type": "module")
 *   open tests/tests.html in a browser
 *
 * Scope: everything in js/tempo.js plus js/settings.js parseSettings — the
 * parts where bugs corrupt measurements silently and are hard to notice
 * by hand. UI/DOM code is exercised manually in the browser.
 */

import { test, assert, assertClose, report } from './harness.js';
import {
  median,
  computeBpm,
  rateDeviation,
  createTempoEngine,
} from '../js/tempo.js';
import { parseSettings, DEFAULT_SETTINGS } from '../js/settings.js';

/* ---------------- median ---------------- */

test('median: odd length picks the middle', () => {
  assertClose(median([3, 1, 2]), 2);
});

test('median: even length averages the two middle values', () => {
  assertClose(median([4, 1, 3, 2]), 2.5);
});

test('median: empty array yields null', () => {
  assert(median([]) === null);
});

test('median: does not mutate its input', () => {
  const input = [3, 1, 2];
  median(input);
  assert(input[0] === 3 && input[1] === 1 && input[2] === 2);
});

/* ---------------- computeBpm ---------------- */

function tapsEvery(intervalMs, count, startAt = 0) {
  return Array.from({ length: count }, (_, i) => startAt + i * intervalMs);
}

test('computeBpm: steady tapping 500 ms apart = 120 BPM (full window of 8)', () => {
  assertClose(computeBpm(tapsEvery(500, 9)), 120, 0.001);
});

test('computeBpm: works with few taps (fewer than the window)', () => {
  assertClose(computeBpm(tapsEvery(500, 3)), 120, 0.001);
  assertClose(computeBpm(tapsEvery(500, 2)), 120, 0.001);
});

test('computeBpm: fewer than two taps yields null (no interval)', () => {
  assert(computeBpm([]) === null);
  assert(computeBpm([1234]) === null);
});

test('computeBpm: rejects a missed-tap outlier (one huge interval)', () => {
  const clean = tapsEvery(500, 9); // 0 .. 4000
  const withHole = [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 5100]; // gap of 1600
  // A plain average would be dragged to ~92 BPM; rejection keeps ~120.
  assertClose(computeBpm(withHole), 120, 3);
  assertClose(computeBpm(clean), 120, 0.001);
});

test('computeBpm: rejects a double-tap outlier (one tiny interval)', () => {
  const withDoubleTap = [0, 500, 1000, 1500, 2000, 2500, 3000, 3050, 3550];
  assertClose(computeBpm(withDoubleTap), 120, 0.5);
});

test('computeBpm: discards spurious duplicate events with zero gap', () => {
  const withDuplicate = [0, 0, 500, 1000, 1500, 2000, 2500, 3000];
  assertClose(computeBpm(withDuplicate), 120, 0.001);
});

test('computeBpm: with <4 intervals the median is not reliable, so include everything', () => {
  // intervals 500, 500, 400 — the 400 is suspicious but the window is too
  // small to be confident, so the spec says: include, don't guess.
  assertClose(computeBpm([0, 500, 1000, 1400]), 60000 / (1400 / 3), 0.01);
});

test('computeBpm: reacts to a real tempo change', () => {
  assertClose(computeBpm(tapsEvery(428, 9)), 60000 / 428, 0.01);
});

/* ---------------- rateDeviation ---------------- */

const thresholds = { greenThreshold: 2, yellowThreshold: 5 };

test('rateDeviation: green within ±2 (inclusive bounds)', () => {
  assert(rateDeviation(0, thresholds) === 'green');
  assert(rateDeviation(2, thresholds) === 'green');
});

test('rateDeviation: yellow within ±5 (exclusive of red)', () => {
  assert(rateDeviation(3, thresholds) === 'yellow');
  assert(rateDeviation(5, thresholds) === 'yellow');
});

test('rateDeviation: red beyond ±5', () => {
  assert(rateDeviation(6, thresholds) === 'red');
  assert(rateDeviation(13, thresholds) === 'red');
});

/* ---------------- engine: series lifecycle ---------------- */

test('engine: repeated taps give live BPM while tapping', () => {
  const engine = createTempoEngine({ timeoutMs: 3000 });
  tapsEvery(500, 5).forEach((t) => engine.tap(t));
  const s = engine.getState();
  assert(s.phase === 'tapping');
  assertClose(s.liveBpm, 120, 0.01);
});

test('engine: series locks after the timeout and becomes the reference', () => {
  const engine = createTempoEngine({ timeoutMs: 1000 });
  [0, 500, 1000].forEach((t) => engine.tap(t));
  assert(engine.tick(1500) === false); // still within the timeout
  assert(engine.tick(2000) === true); // 1000 ms after the last tap → lock
  const s = engine.getState();
  assert(s.phase === 'locked');
  assert(s.series.length === 1);
  assertClose(s.series[0].bpm, 120, 0.001);
  assert(s.referenceBpm === 120);
  assert(s.series[0].deviation === null, 'reference series has no deviation');
  assert(s.series[0].rating === null);
  assert(s.liveBpm === null, 'no live BPM while locked');
});

test('engine: a single tap then silence locks nothing', () => {
  const engine = createTempoEngine({ timeoutMs: 1000 });
  engine.tap(0);
  engine.tick(2000);
  const s = engine.getState();
  assert(s.phase === 'idle');
  assert(s.series.length === 0, 'a tempo-less series must not be recorded');
});

test('engine: later series carry signed deviation + rating vs the reference', () => {
  const engine = createTempoEngine({ timeoutMs: 500 });
  [0, 500, 1000].forEach((t) => engine.tap(t));
  engine.tick(1500); // reference: 120 BPM

  [3000, 3450, 3900].forEach((t) => engine.tap(t)); // 450 ms → ≈133 BPM
  engine.tick(4400);

  const s = engine.getState();
  assert(s.series.length === 2);
  assert(s.series[1].n === 2);
  assertClose(s.series[1].bpm, 133, 0.001);
  assert(s.series[1].deviation === 13, 'deviation is frozen at lock time');
  assert(s.series[1].rating === 'red');
});

test('engine: tap while locked starts a fresh series (windows do not leak)', () => {
  const engine = createTempoEngine({ timeoutMs: 1000 });
  [0, 500, 1000].forEach((t) => engine.tap(t));
  engine.tick(2000); // lock series #1
  engine.tap(3000);
  const s = engine.getState();
  assert(s.phase === 'tapping');
  assert(s.liveBpm === null, 'new series has no interval yet');
  assert(s.series.length === 1, 'locked series list unchanged');
});

test('engine: the rolling window slides — early taps stop mattering', () => {
  const engine = createTempoEngine({ timeoutMs: 3000 });
  // One slow first interval (1000 ms), then steady 500 ms tapping forever.
  const taps = [0, 1000, ...tapsEvery(500, 8, 1500)];
  taps.forEach((t) => engine.tap(t));
  // Without the sliding window the 1000 ms interval would still drag the
  // average down to ~108 BPM; with it, the last 8 intervals give 120.
  assertClose(engine.getState().liveBpm, 120, 1);
});

test('engine: a tour can restore a series in progress without keeping practice taps', () => {
  const engine = createTempoEngine();
  engine.tap(0);
  engine.tap(500);
  const original = engine.snapshotSession();
  engine.reset();
  engine.tap(650);
  engine.tap(1050);
  engine.restoreSession(original);
  assert(engine.getState().liveBpm === 120);
  assert(engine.getState().tapCount === 2);
  engine.tap(1000);
  assert(engine.getState().liveBpm === 120);
});

test('engine: reset clears series, reference and phase', () => {
  const engine = createTempoEngine({ timeoutMs: 1000 });
  [0, 500, 1000].forEach((t) => engine.tap(t));
  engine.tick(2000);
  engine.reset();
  const s = engine.getState();
  assert(s.phase === 'idle');
  assert(s.series.length === 0);
  assert(s.referenceBpm === null);
});

test('engine: rates are derived from current settings, not frozen', () => {
  const engine = createTempoEngine({ timeoutMs: 1000, yellowThreshold: 2 });
  [0, 500, 1000].forEach((t) => engine.tap(t));
  engine.tick(2000);
  [3000, 3500, 4000].forEach((t) => engine.tap(t));
  engine.tick(5000); // series #2 at 120 BPM → deviation 0 → green either way
  assert(engine.getState().series[1].rating === 'green');
  engine.applySettings({ yellowThreshold: 5 }); // loosening must not uncolor
  assert(engine.getState().series[1].rating === 'green');
});

/* ---------------- engine: metronome handoff (setReference) ---------------- */

test('engine: setReference seeds a synthetic locked reference series', () => {
  const engine = createTempoEngine({ timeoutMs: 1000 });
  assert(engine.setReference(115) === true);
  const s = engine.getState();
  assert(s.phase === 'locked');
  assert(s.referenceBpm === 115);
  assert(s.series.length === 1);
  assert(s.series[0].n === 1 && s.series[0].bpm === 115 && s.series[0].deviation === null);
});

test('engine: setReference rejects nonsense without corrupting state', () => {
  const engine = createTempoEngine({ timeoutMs: 1000 });
  engine.setReference(115);
  assert(engine.setReference(-5) === false);
  assert(engine.setReference(Number.NaN) === false);
  const s = engine.getState();
  assert(s.series.length === 1 && s.referenceBpm === 115);
});

test('engine: tapping after setReference measures deviations vs the seeded BPM', () => {
  const engine = createTempoEngine({ timeoutMs: 1000 });
  engine.setReference(115);
  [3000, 3500, 4000].forEach((t) => engine.tap(t)); // 120 BPM measured
  engine.tick(5000);
  const s = engine.getState();
  assert(s.series.length === 2);
  assert(s.series[1].deviation === 5); // 120 vs 115
  assert(s.series[1].rating === 'yellow'); // |5| ≤ yellow(5)
});

/* ---------------- live deviation of the in-progress series ---------------- */

test('engine: liveDeviation tracks the series in progress vs the reference', () => {
  const engine = createTempoEngine({ timeoutMs: 1000 });
  [0, 500, 1000].forEach((t) => engine.tap(t));
  engine.tick(2000); // reference: 120 BPM
  [3000, 3450].forEach((t) => engine.tap(t)); // 450 ms → ≈133 BPM
  const s = engine.getState();
  assert(s.phase === 'tapping');
  assert(s.liveDeviation === 13, 'rounded like the display, signed like a locked series');
});

test('engine: liveDeviation is null for the first series and while locked', () => {
  const engine = createTempoEngine({ timeoutMs: 1000 });
  [0, 500].forEach((t) => engine.tap(t));
  assert(engine.getState().liveDeviation === null, 'no reference yet');
  engine.tick(2000); // locks the reference series
  assert(engine.getState().liveDeviation === null, 'nothing in progress');
});

/* ---------------- settings parsing ---------------- */

test('parseSettings: garbage input falls back to defaults', () => {
  for (const junk of [null, 'nope', 42, {}, { timeoutMs: 'abc' }]) {
    const s = parseSettings(junk);
    assert(s.greenThreshold === DEFAULT_SETTINGS.greenThreshold);
    assert(s.yellowThreshold === DEFAULT_SETTINGS.yellowThreshold);
    assert(s.timeoutMs === DEFAULT_SETTINGS.timeoutMs);
  }
});

test('parseSettings: clamps values into safe ranges', () => {
  const s = parseSettings({ greenThreshold: 999, yellowThreshold: -4, timeoutMs: 1 });
  assert(s.greenThreshold === 1, 'green clamped, then swapped below yellow');
  assert(s.yellowThreshold === 30, 'yellow clamped to max (swap applied)');
  assert(s.timeoutMs === 500, 'timeout clamped to the minimum');
});

test('parseSettings: green > yellow is corrected by swapping', () => {
  const s = parseSettings({ greenThreshold: 4, yellowThreshold: 2 });
  assert(s.greenThreshold === 2 && s.yellowThreshold === 4);
});

test('parseSettings: fractional timeouts are rounded to whole ms', () => {
  assert(parseSettings({ timeoutMs: 2500.6 }).timeoutMs === 2501);
});

/* ---------------- report ---------------- */

report('tempo logic');
