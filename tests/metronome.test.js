/**
 * Pure-function tests for the metronome mode: clamping, mode handoff, the
 * tap-to-set roll, scheduler math (beat-clock) and metronome settings
 * parsing. Zero dependencies — shared harness, runs in Node AND browser:
 *
 *   node tests/metronome.test.js
 *   open tests/tests.html in a browser
 *
 * The audio engine itself (js/metronome.js) needs a real AudioContext and
 * is exercised by hand in the browser; everything here covers the math
 * and decisions that would silently corrupt the beat or the tempo handoff
 * if wrong.
 */

import { test, assert, assertClose, report } from './harness.js';
import { clampBpm, metronomeBpmOnSwitch, createTempoTapRoll, pickAutoBpm, freshTapBpm } from '../js/mode.js';
import { secondsPerBeat, createBeatClock } from '../js/beat-clock.js';
import { createTempoEngine } from '../js/tempo.js';
import {
  parseMetronomeSettings,
  DEFAULT_METRONOME_SETTINGS,
  parseKeysSettings,
  migrateKeysV1ToV2,
  parsePedalBehavior,
} from '../js/settings.js';
import { DEFAULT_KEYS, createKeyRouter, formatCode, shortKeyLabel, functionBoundTo } from '../js/keys.js';

/* ---------------- clampBpm ---------------- */

test('clampBpm: clamps into 30–200', () => {
  assert(clampBpm(10) === 30);
  assert(clampBpm(500) === 200);
  assert(clampBpm(30) === 30 && clampBpm(200) === 200);
});

test('clampBpm: rounds to whole BPM', () => {
  assert(clampBpm(119.6) === 120);
  assert(clampBpm(64.4) === 64);
});

test('clampBpm: non-numeric input falls back (default 120)', () => {
  assert(clampBpm('nope') === 120);
  assert(clampBpm(Number.NaN) === 120);
  assert(clampBpm('42') === 42, 'numeric strings are legitimate input');
  assert(clampBpm(Number.NaN, 90) === 90, 'custom fallback respected');
});

/* ---------------- mode handoff (pure halves) ---------------- */

test('handoff Tap→Metronome: reference wins over saved tempo', () => {
  assert(metronomeBpmOnSwitch({ referenceBpm: 135, savedBpm: 137 }) === 135);
});

test('handoff Tap→Metronome: saved metronome tempo is the fallback', () => {
  assert(metronomeBpmOnSwitch({ savedBpm: 137 }) === 137);
  assert(metronomeBpmOnSwitch({}) === 120, 'default 120 with nothing at all');
  assert(metronomeBpmOnSwitch({ referenceBpm: null, savedBpm: null }) === 120);
});

test('handoff Tap→Metronome: result is clamped like any other tempo', () => {
  assert(metronomeBpmOnSwitch({ referenceBpm: 999 }) === 200);
  assert(metronomeBpmOnSwitch({ referenceBpm: null, savedBpm: 5 }) === 30);
});

test('handoff Metronome→Tap: setReference seeds the reference series', () => {
  const engine = createTempoEngine({ timeoutMs: 1000 });
  engine.setReference(118);
  const s = engine.getState();
  assert(s.phase === 'locked');
  assert(s.referenceBpm === 118);
  assert(s.series.length === 1 && s.series[0].n === 1);
  assert(s.series[0].deviation === null && s.series[0].rating === null);
});

/* ---------------- tap-to-set roll ---------------- */

test('tap roll: applies only from the 3rd tap ("apply after 3 taps")', () => {
  const roll = createTempoTapRoll();
  roll.tap(0);
  assert(roll.getBpm() === null);
  roll.tap(500);
  assert(roll.getBpm() === null);
  roll.tap(1000); // two 500 ms intervals → 120 BPM
  assertClose(roll.getBpm(), 120, 0.001);
});

test('tap roll: reuses the outlier rejection from the tempo module', () => {
  const roll = createTempoTapRoll();
  // steady 500 ms with one accidental double tap near the end
  [0, 500, 1000, 1500, 2000, 2500, 3000, 3050, 3550].forEach((t) => roll.tap(t));
  assertClose(roll.getBpm(), 120, 0.5);
});

test('tap roll: window slides on long rolls', () => {
  const roll = createTempoTapRoll();
  // one slow first tap, then steady 500 ms — the old outlier must vanish
  // out of the window exactly like in tap mode.
  const taps = [0, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000];
  taps.forEach((t) => roll.tap(t));
  assertClose(roll.getBpm(), 120, 1);
});

test('tap roll: expires after the timeout like a series in tap mode', () => {
  const roll = createTempoTapRoll({ timeoutMs: 3000 });
  [0, 500, 1000].forEach((t) => roll.tap(t));
  assert(roll.tick(3999) === false); // last tap 1000, 2999 ms of silence
  assert(roll.tick(4000) === true); // 3000 ms → expired
  assert(roll.getBpm() === null);
  assert(roll.tapCount() === 0);
  // A fresh roll starts cleanly (the RUNNING metronome keeps its tempo).
  roll.tap(0);
  roll.tap(500);
  roll.tap(1000);
  assertClose(roll.getBpm(), 120, 0.001);
});

/* ---------------- beat-clock: basic scheduling ---------------- */

test('secondsPerBeat: the single tempo→time conversion', () => {
  assertClose(secondsPerBeat(120), 0.5, 0.0001);
  assertClose(secondsPerBeat(200), 0.3, 0.0001);
});

test('beat-clock: schedules beats on the audio clock, wraps at beatsPerBar', () => {
  const clock = createBeatClock({ bpm: 120 });
  clock.start(10);
  const due = clock.advance(11.99); // 120 BPM = 0.5 s per beat
  assert(due.length === 4);
  assertClose(due[0].time, 10, 0.0001);
  assertClose(due[3].time, 11.5, 0.0001);
  assert(due.map((b) => b.beat).join(',') === '0,1,2,3');

  const next = clock.advance(14.9);
  assertClose(next[0].time, 12, 0.0001);
  assert(next[0].beat === 0, 'bar wraps: 5th beat is again the accent');
});

test('beat-clock: custom beatsPerBar stays a pure parameter', () => {
  const clock = createBeatClock({ bpm: 120, beatsPerBar: 3 });
  clock.start(0);
  // advance includes beats AT the horizon: up to (but excl.) 2.0 → 4 beats
  const due = clock.advance(1.99);
  assert(due.map((b) => b.beat).join(',') === '0,1,2,0');
});

test('beat-clock: not-started clocks schedule nothing', () => {
  const clock = createBeatClock({ bpm: 120 });
  assert(clock.advance(100).length === 0);
  clock.start(0);
  clock.stop();
  assert(clock.advance(100).length === 0);
});

test('beat-clock: restart resets to beat 1 at the new start time', () => {
  const clock = createBeatClock({ bpm: 120 });
  clock.start(5);
  clock.advance(6.6); // beats at 5.0 (idx 0), 6.0 (idx 1)
  clock.stop();
  clock.start(20);
  const due = clock.advance(20.01);
  assert(due.length === 1);
  assert(due[0].beat === 0, 'always restarts on beat 1');
  assertClose(due[0].time, 20, 0.0001);
});

/* ---------------- beat-clock: live tempo change (no glitch) ---------------- */

test('beat-clock: live tempo change keeps the stream running, no restart', () => {
  const clock = createBeatClock({ bpm: 120 });
  clock.start(0);
  const first = clock.advance(1.01); // beats at 0.0, 0.5, 1.0 → next 1.5
  assert(first.length === 3 && first[2].beat === 2);

  // Change tempo while playing — the beat at 1.5 keeps its position (it is
  // already next in line), everything after follows the new 0.25 s grid.
  clock.setBpm(240);
  const after = clock.advance(2.55);
  assert(after.map((b) => b.beat).join(',') === '3,0,1,2,3');
  assertClose(after[0].time, 1.5, 0.0001);
  assertClose(after[1].time, 1.75, 0.0001, 'new interval applies right after');
  assertClose(after[4].time, 2.5, 0.0001);

  // Continuity: no gap and no overlap across the change (1.0 → 1.5 → 1.75).
  assertClose(after[0].time - first[2].time, 0.5, 0.0001);
  assertClose(after[1].time - after[0].time, 0.25, 0.0001);
});

test('beat-clock: tempo set while stopped applies from the first beat', () => {
  const clock = createBeatClock({ bpm: 100 });
  clock.setBpm(60); // 1.0 s per beat
  clock.start(0);
  const due = clock.advance(1.9);
  assert(due.length === 2);
  assertClose(due[1].time, 1.0, 0.0001, '60 BPM grid, not the initial 100');
});

test('beat-clock: setBpm ignores nonsense instead of stalling the clock', () => {
  const clock = createBeatClock({ bpm: 120 });
  clock.setBpm(0); // would freeze scheduling (infinite interval) if applied
  clock.setBpm(Number.NaN);
  clock.start(0);
  const due = clock.advance(2.51);
  assert(due.length === 6, 'still on the untouched 120 BPM grid');
});

/* ---------------- metronome settings parsing ---------------- */

const metroDefaults = {
  bpm: DEFAULT_METRONOME_SETTINGS.bpm,
  volume: DEFAULT_METRONOME_SETTINGS.volume,
  muted: DEFAULT_METRONOME_SETTINGS.muted,
  visualMode: DEFAULT_METRONOME_SETTINGS.visualMode,
  beatsPerBar: DEFAULT_METRONOME_SETTINGS.beatsPerBar,
};

test('parseMetronomeSettings: garbage falls back to defaults', () => {
  for (const junk of [null, 'nope', 7, {}, { bpm: 'abc' }]) {
    const s = parseMetronomeSettings(junk);
    assert(s.bpm === metroDefaults.bpm);
    assertClose(s.volume, metroDefaults.volume, 0.001);
    assert(s.muted === metroDefaults.muted);
    assert(s.visualMode === metroDefaults.visualMode);
    assert(s.beatsPerBar === metroDefaults.beatsPerBar);
  }
});

test('parseMetronomeSettings: clamps into safe ranges', () => {
  const s = parseMetronomeSettings({ bpm: 500, volume: 5, beatsPerBar: 99 });
  assert(s.bpm === 200);
  assert(s.volume === 1);
  assert(s.beatsPerBar === 8);
  const s2 = parseMetronomeSettings({ bpm: 1, volume: -2, beatsPerBar: 1 });
  assert(s2.bpm === 30);
  assert(s2.volume === 0);
  assert(s2.beatsPerBar === 2);
});

test('parseMetronomeSettings: strict booleans and known visual modes', () => {
  assert(parseMetronomeSettings({ muted: 'yes' }).muted === false);
  assert(parseMetronomeSettings({ muted: true }).muted === true);
  assert(parseMetronomeSettings({ visualMode: 'pulse' }).visualMode === 'flash',
    'unregistered mode falls back — visuals.js and settings.js must agree');
});

test('parseMetronomeSettings: rounds numerics', () => {
  assert(parseMetronomeSettings({ bpm: 132.6 }).bpm === 133);
  assertClose(parseMetronomeSettings({ volume: 0.456 }).volume, 0.46, 0.0001);
});

/* ---------------- auto-BPM display selection (pure) ----------------
   The auto engine (js/autoBpm.js) is browser-only, but everything it
   feeds is decided here: which value displays, and when tapping steers
   the choice. Spec example: auto hears 120, the player taps ~60 → 60. */

test('pickAutoBpm: without a fresh tap the library main value is shown untouched', () => {
  const r = pickAutoBpm(126, [{ bpm: 126, relation: 'top' }, { bpm: 63, relation: 'half' }], null);
  assert(r.bpm === 126 && r.viaTap === false && r.label === null);
  assert(pickAutoBpm(118, [], 0).bpm === 118, 'a nonsense tap count is no guidance');
});

test('pickAutoBpm: null/garbage engine value → null (no display at all)', () => {
  assert(pickAutoBpm(null, [], 60) === null);
  assert(pickAutoBpm(Number.NaN, [], 60) === null);
  assert(pickAutoBpm(0) === null);
});

test('pickAutoBpm: the spec example — auto 120, taps ~60 → 60 ("½ via tap")', () => {
  // Even when the half candidate is missing entirely, the derived ×0.5 wins.
  const r = pickAutoBpm(122, [{ bpm: 122, relation: 'top' }], 61.4);
  assert(r.bpm === 61, '122/2 = 61, nearest to the tapped ~61');
  assert(r.viaTap === true);
  assert(r.label === '½ via tap');
});

test('pickAutoBpm: nearest among candidates AND derived multiples wins', () => {
  // Auto 121, tap 82: candidates are 121 / 60.5-ish; nearest is ⅔×121 ≈ 80.67 → 81.
  const r = pickAutoBpm(121, [{ bpm: 121, relation: 'top' }, { bpm: 61, relation: 'half' }], 82);
  assert(r.bpm === 81 && r.label === '⅔ via tap');
  // 1.5× also applies when no candidate is near: tap ~179 of a 120 song → 180.
  const r2 = pickAutoBpm(120, [{ bpm: 120, relation: 'top' }], 179);
  assert(r2.bpm === 180 && r2.label === '1½ via tap');
  // 2×: a fast player tapping the double-time of a 61 analysis.
  const r3 = pickAutoBpm(61, [{ bpm: 61, relation: 'top' }], 121);
  assert(r3.bpm === 122 && r3.label === '2× via tap');
});

test('pickAutoBpm: exact tie keeps the library main value', () => {
  // tap 150 == midpoint of 120 and 180 (1.5×): distance 30 both — main wins.
  const r = pickAutoBpm(120, [{ bpm: 120, relation: 'top' }], 150);
  assert(r.bpm === 120 && r.viaTap === true);
});

test('pickAutoBpm: solid vs hollow is reported through viaTap', () => {
  assert(pickAutoBpm(90, [{ bpm: 90 }], 45.5).viaTap === true);
});

test('freshTapBpm: live estimate leads while tapping', () => {
  const state = { phase: 'tapping', liveBpm: 63.4, lastSeries: { bpm: 61 } };
  assertClose(freshTapBpm(state, 1000, 1500, 3000), 63.4, 0.001);
});

test('freshTapBpm: the just-locked series speaks inside the window', () => {
  const state = { phase: 'locked', liveBpm: null, lastSeries: { bpm: 61 } };
  assert(freshTapBpm(state, 5000, 5500, 3000) === 61);
});

test('freshTapBpm: guidance expires with the series timeout window', () => {
  const state = { phase: 'locked', lastSeries: { bpm: 61 } };
  assert(freshTapBpm(state, 0, 3001, 3000) === null, '3.001 s of silence = stale');
  assert(freshTapBpm(state, null, 100, 3000) === null, 'never tapped → no guidance');
  const staleSeries = { phase: 'locked', lastSeries: { bpm: 61 } };
  assert(freshTapBpm(staleSeries, 10000, 99950, 3000) === null,
    'an old lock plus fresh single tap above timeout is stale too');
  const oneTap = { phase: 'tapping', liveBpm: null };
  assert(freshTapBpm(oneTap, 99900, 99950, 3000) === null,
    'a single fresh tap has no tempo estimate yet');
});

/* ---------------- keyboard & pedal mapping (pure) ----------------
   js/keys.js holds the action ids, defaults and the runtime router;
   settings.js persists them under its own versioned key. The router is
   exercised with fake key events here — no DOM keyboard needed. */

test('parseKeysSettings: garbage falls back to the default table', () => {
  for (const junk of [null, 'nope', 7, {}, []]) {
    const s = parseKeysSettings(junk);
    assert(s.tapStop === 'ArrowDown');
    assert(s.contextAction === 'ArrowUp');
    assert(s.prevView === 'ArrowLeft');
    assert(s.nextView === 'ArrowRight');
    assert(s.toggleAuto === 'KeyA', 'Toggle Auto defaults to A');
    assert(s.resetAll === 'KeyR' && s.fullscreen === 'KeyF' && s.graphToggle === 'KeyG',
      'the letter row R/A/F/G is bound by default');
  }
});

test('migrateKeysV1ToV2: untouched v1 record receives the new letter row', () => {
  const v1 = parseKeysSettings({ tapStop: 'ArrowDown', contextAction: 'ArrowUp' });
  const m = migrateKeysV1ToV2(v1);
  assert(m.tapStop === 'ArrowDown' && m.contextAction === 'ArrowUp');
  assert(m.toggleAuto === 'KeyA' && m.resetAll === 'KeyR');
  assert(m.fullscreen === 'KeyF' && m.graphToggle === 'KeyG');
});

test('migrateKeysV1ToV2: custom bindings are kept and claim their keys', () => {
  const m = migrateKeysV1ToV2({ tapStop: 'KeyJ', prevView: 'BracketLeft', graphToggle: 'KeyP' });
  assert(m.tapStop === 'KeyJ' && m.prevView === 'BracketLeft' && m.graphToggle === 'KeyP');
  assert(m.contextAction === 'ArrowUp', 'untouched default survives');
  assert(m.fullscreen === 'KeyF' && m.resetAll === 'KeyR' && m.toggleAuto === 'KeyA');
});

test('migrateKeysV1ToV2: explicit unbinding of a primary action stays unbound', () => {
  const m = migrateKeysV1ToV2({ tapStop: null, contextAction: 'ArrowUp' });
  assert(m.tapStop === null, 'Clear pressed in v1 → still unbound');
  assert(m.contextAction === 'ArrowUp');
});

test('migrateKeysV1ToV2: never shadows a kept binding with a new default', () => {
  // v1 user rebound graphToggle to KeyA and fullscreen to KeyR — the new
  // toggleAuto/resetAll defaults must not take those keys away from them.
  const m = migrateKeysV1ToV2({ graphToggle: 'KeyA', fullscreen: 'KeyR' });
  assert(m.graphToggle === 'KeyA' && m.fullscreen === 'KeyR');
  assert(m.toggleAuto === null, 'toggleAuto gives way, no silent shadowing');
  assert(m.resetAll === null, 'its default key is likewise occupied → unbound');
});

test('migrateKeysV1ToV2: junk-in but untouched → pure defaults', () => {
  const m = migrateKeysV1ToV2({});
  assert(m.tapStop === 'ArrowDown' && m.toggleAuto === 'KeyA' && m.resetAll === 'KeyR');
});

test('parsePedalBehavior: only auto deviates; everything else is tap', () => {
  assert(parsePedalBehavior('tap') === 'tap');
  assert(parsePedalBehavior('auto') === 'auto');
  for (const junk of [null, undefined, 'Auto', 1, {}, 'togglr']) {
    assert(parsePedalBehavior(junk) === 'tap');
  }
});

test('shortKeyLabel: arrows become glyphs, letters stay names, null is dash', () => {
  assert(shortKeyLabel('ArrowDown') === '↓');
  assert(shortKeyLabel('ArrowUp') === '↑');
  assert(shortKeyLabel('ArrowLeft') === '←');
  assert(shortKeyLabel('ArrowRight') === '→');
  assert(shortKeyLabel('KeyA') === 'A');
  assert(shortKeyLabel('Space') === 'Space');
  assert(shortKeyLabel(null) === '—');
});

test('parseKeysSettings: junk codes become null, unknown ids are dropped', () => {
  const s = parseKeysSettings({
    tapStop: 42, // wrong type → null
    contextAction: 'definitely not a code', // pattern mismatch → null
    prevView: 'KeyJ', // valid, kept
    bogusAction: 'KeyQ', // unknown id → dropped entirely
    graphToggle: 'none', // explicit none → null
  });
  assert(s.tapStop === null && s.contextAction === null);
  assert(s.prevView === 'KeyJ');
  assert(s.graphToggle === null);
  assert(!('bogusAction' in s), 'unknown ids never enter the mapping');
});

test('formatCode: readable names for KeyX/DigitX, dash for unbound', () => {
  assert(formatCode('KeyJ') === 'J');
  assert(formatCode('Digit3') === '3');
  assert(formatCode('ArrowDown') === 'ArrowDown');
  assert(formatCode('Space') === 'Space');
  assert(formatCode(null) === '—');
});

test('createKeyRouter: a bound key dispatches its action exactly once', () => {
  const router = createKeyRouter();
  let taps = 0;
  router.on('tapStop', () => { taps += 1; });
  router.setMapping({ tapStop: 'ArrowDown', contextAction: 'ArrowUp' });
  const ev = { code: 'ArrowDown', repeat: false };
  assert(router.handleKeydown(ev) === 'tapStop', 'returns the consumed action');
  assert(taps === 1);
  assert(router.handleKeydown({ code: 'ArrowDown', repeat: true }) === null,
    'auto-repeat is never a second press (one press = one action)');
  assert(router.handleKeydown({ code: 'F1', repeat: false }) === null,
    'unbound codes dispatch nothing');
  assert(taps === 1);
});

test('createKeyRouter: setMapping swaps bindings live; dispatch triggers holes', () => {
  const router = createKeyRouter();
  let resets = 0;
  let starts = 0;
  router.on('resetAll', () => { resets += 1; });
  router.on('tapStop', () => { starts += 1; });
  router.setMapping({ tapStop: 'KeyZ', resetAll: 'KeyR' });
  assert(router.handleKeydown({ code: 'ArrowDown', repeat: false }) === null,
    'old ArrowDown binding is gone after rebinding');
  router.handleKeydown({ code: 'KeyZ', repeat: false });
  assert(starts === 1);
  assert(router.dispatch('resetAll') === true, 'direct dispatch for app shells');
  assert(resets === 1);
  assert(router.dispatch('graphToggle') === false, 'no handler → no dispatch');
});

test('functionBoundTo finds a conflict binding', () => {
  const mapping = { tapStop: 'KeyZ', contextAction: 'ArrowUp', resetAll: 'KeyZ' };
  assert(functionBoundTo(mapping, 'KeyZ') === 'tapStop',
    'first bound action wins (KEY_FUNCTIONS order)');
  assert(functionBoundTo(mapping, 'ArrowUp') === 'contextAction');
  assert(functionBoundTo(mapping, 'F9') === null);
});

/* ---------------- report ---------------- */

report('metronome logic');
