/**
 * Onboarding (guided tour) suite — the PURE parts:
 * - the versioned onboarding storage record + the auto-show decision,
 * - planRestore(): the data-isolation rule around tour measurements,
 * - buildTourSteps(): the full tour script, incl. chapter-table sanity,
 * - tempo.js setSeries(): restoring a pre-tour series snapshot.
 *
 * Runs headless with `node tests/onboarding.test.js` (npm test) and in
 * the browser via tests/runner.js.
 */

import { test, assert, report } from './harness.js';
import {
  parseOnboardingState,
  shouldAutoShowOnboarding,
  loadOnboardingState,
} from '../js/settings.js';
import { planRestore, buildTourSteps, ONBOARDING_CHAPTERS } from '../js/onboarding.js';
import { createTempoEngine } from '../js/tempo.js';

/* ---------------- onboarding storage record ---------------- */

test('onboarding state: junk input falls back to defaults', () => {
  for (const junk of [null, undefined, 'yes', 41, [], true, { completed: 'true', optedOut: 1 }]) {
    const parsed = parseOnboardingState(junk);
    assert(parsed.completed === false && parsed.optedOut === false, `junk ${JSON.stringify(junk)} must sanitize to defaults, got ${JSON.stringify(parsed)}`);
  }
});

test('onboarding state: strict booleans survive', () => {
  assert(parseOnboardingState({ completed: true }).completed === true);
  assert(parseOnboardingState({ completed: true }).optedOut === false);
  assert(parseOnboardingState({ optedOut: true, completed: true }).optedOut === true);
});

test('onboarding state: blocked storage fails silent to defaults', () => {
  // No localStorage in the headless runner (Node) — must never throw.
  const state = loadOnboardingState();
  assert(state.completed === false && state.optedOut === false,
    'no storage → defaults');
});

test('auto-show: only users without completion AND without opt-out see it', () => {
  assert(shouldAutoShowOnboarding({ completed: false, optedOut: false }) === true);
  assert(shouldAutoShowOnboarding(null) === true, 'no record → first start shows');
  assert(shouldAutoShowOnboarding({ completed: true, optedOut: false }) === false);
  assert(shouldAutoShowOnboarding({ completed: false, optedOut: true }) === false);
  assert(shouldAutoShowOnboarding({ completed: 'no', optedOut: 'x' }) === true,
    'junk → both flags false → shows again ("Not now" semantics)');
});

/* ---------------- data isolation (planRestore) ---------------- */

const SNAPSHOT = {
  seriesRows: [{ n: 1, bpm: 118, deviation: null }],
  autoPoints: [{ bpm: 120, viaTap: false }],
  metroBpm: 96,
  pedalBehavior: 'auto',
};

test('planRestore: without a snapshot there is nothing to restore', () => {
  assert(planRestore(null, false) === 'discard');
  assert(planRestore(undefined, true) === 'discard');
});

test('planRestore: pre-tour data comes back after the tour', () => {
  assert(planRestore(SNAPSHOT, false) === 'restore');
});

test('planRestore: the user\u2019s own Reset all wins — no resurrection', () => {
  assert(planRestore(SNAPSHOT, true) === 'discard');
});

/* ---------------- tour script + chapter table ---------------- */

const steps = buildTourSteps();

test('tour script: every step has a title and a description', () => {
  for (const [index, step] of steps.entries()) {
    assert(typeof step.title === 'string' && step.title.length > 0, `step ${index} title`);
    assert(typeof step.description === 'string' && step.description.length > 0, `step ${index} description`);
  }
});

test('tour script: only the final step skips the element highlight', () => {
  const finals = steps.filter((s) => s.element === undefined);
  assert(finals.length === 1, `exactly one elementless (centered) step, got ${finals.length}`);
  assert(finals[0] === steps[steps.length - 1], 'the centered step is last');
});

test('tour script: the interactive gates exist', () => {
  const gateIds = steps.map((s) => s.gate).filter(Boolean);
  // Tap 4×, series lock, second series, Reset, auto on, reading,
  // tap-to-steer, pedal flip, navigate, start, stop→tap, return-to-Tap,
  // compare-with-reference.
  assert(gateIds.length >= 13, `expected at least 13 gated steps, got ${gateIds.length}`);
  assert(new Set(gateIds).size === gateIds.length, 'gate ids are unique');
});

test('tour script: the metronome + return chapters keep the page interactive', () => {
  // Tabs, swipes, the BPM row and play/stop must stay tappable while
  // those steps run: driver frees the overlay exactly when
  // allowPageInteraction is set for the active step.
  for (const step of steps) {
    const interactive = step.chapter === 'metronome' || step.chapter === 'reference';
    assert(Boolean(step.allowPageInteraction) === interactive,
      `${step.id ?? 'final'} page interaction must be ${interactive}`);
  }
});

test('tour script: chapter 4 walks return + reference comparison', () => {
  const back = steps.find((s) => s.id === 'nav-back');
  const compare = steps.find((s) => s.id === 'compare-reference');
  assert(back.chapter === 'reference' && compare.chapter === 'reference');
  assert(back.task.includes('Stop the metronome'), 'Step A asks to stop and return');
  assert(back.gate === 'returnToTap');
  assert(compare.task.toLowerCase().includes('faster or slower'),
    'Step B asks for a drift measurement');
  assert(compare.gate === 'compared');
  // The final bubble closes the reference story:
  const final = steps[steps.length - 1];
  assert(final.description.includes('transfer tempo to and from the metronome'),
    'the celebration mentions the metronome handoff');
});

test('tour script: 20 steps — chapter 4 gained one, the counter is dynamic', () => {
  // Eight chapter-1 steps + four auto + five metronome + two reference
  // + one final. The UI never hardcodes the number: progressText is
  // "{{current}} of {{total}}", so "Step X of 20" updates itself.
  assert(steps.length === 20, `expected 20 steps, got ${steps.length}`);
});

test('tour script: interactive steps carry a task + confirmation, explanatory steps none', () => {
  for (const [index, step] of steps.entries()) {
    if (step.gate) {
      assert(typeof step.task === 'string' && step.task.length > 0, `step ${index} task`);
      assert(typeof step.done === 'string' && step.done.length > 0, `step ${index} done text`);
    } else {
      // §4: no green check without an actual task to complete.
      assert(step.task === undefined && step.done === undefined,
        `step ${index} is explanatory: no task/done fields`);
    }
  }
});

test('tour script: chapter table matches the actual step chapters', () => {
  // Each chapter's startStep MUST point at the FIRST step of its chapter.
  for (const chapter of ONBOARDING_CHAPTERS) {
    const first = steps.findIndex((s) => s.chapter === chapter.id);
    assert(chapter.startStep === first,
      `${chapter.id} starts at ${chapter.startStep}, first "tap"-chapter step is ${first}`);
  }
  // Non-chapter steps: only the final celebration.
  const outsiders = steps
    .map((s, i) => [s.chapter, i])
    .filter(([chapter]) => chapter === null || chapter === undefined)
    .map(([, i]) => i);
  assert(outsiders.every((i) => i === steps.length - 1),
    `only the last step is outside a chapter, got ${outsiders}`);
});

test('tour script: texts embed the CURRENT bindings and settings', () => {
  const custom = buildTourSteps({
    tapKey: 'SPC',
    contextKey: 'K',
    greenBpm: 3,
    yellowBpm: 7,
    timeoutSeconds: 5,
  });
  assert(custom.find((s) => s.id === 'tap-first').description.includes('SPC'),
    'tap key label baked in');
  assert(custom.find((s) => s.id === 'metro-stop-retap').description.includes('K'),
    'context key label baked in');
  assert(custom.find((s) => s.id === 'metro-stop-retap').description.includes('SPC'),
    'tap key label baked into the stage loop');
  assert(custom[2].description.includes('±3'), 'green threshold baked in');
  assert(custom[2].description.includes('±7'), 'yellow threshold baked in');
  assert(custom.find((s) => s.id === 'series-lock').task.includes('5 seconds'),
    'live timeout baked into the task text');
});

/* ---------------- tempo.js setSeries (snapshot restore) ---------------- */

test('setSeries: restores a getState() snapshot exactly', () => {
  const engine = createTempoEngine();
  engine.tap(0);
  engine.tap(700);
  engine.tap(1400);
  engine.tick(6400); // lock series 1
  engine.tap(6400);
  engine.tap(7100);
  engine.tick(12100); // lock series 2

  const snapshot = engine.getState().series.map(({ n, bpm, deviation }) => ({ n, bpm, deviation }));
  const fresh = createTempoEngine();
  fresh.tap(0);
  fresh.tap(400); // junk series in the way
  assert(fresh.setSeries(snapshot) === true);
  const restored = fresh.getState();
  assert(restored.phase === 'locked', 'restored series list is locked');
  assert(restored.series.length === 2, 'both series are back');
  assert(restored.series[1].bpm === snapshot[1].bpm, 'BPMs survive');
  assert(restored.referenceBpm === snapshot[0].bpm, 'reference is series 1');
  assert(restored.series[1].deviation === snapshot[1].deviation, 'deviation survives');
});

test('setSeries: empty list clears the engine back to idle', () => {
  const engine = createTempoEngine();
  engine.setReference(120);
  assert(engine.setSeries([]) === true);
  const state = engine.getState();
  assert(state.phase === 'idle' && state.series.length === 0);
});

test('setSeries: extra fields (rating) are ignored, junk rejected untouched', () => {
  const engine = createTempoEngine();
  engine.setReference(120);
  const before = engine.getState();

  assert(engine.setSeries([{ n: 1, bpm: 100, deviation: null, rating: 'green' }]) === true);
  assert(engine.getState().series[0].bpm === 100);

  engine.setSeries([{ n: 1, bpm: 120, deviation: null }]);
  const junkBatches = [
    'nope', // not an array
    [{ n: 0, bpm: 100, deviation: null }], // n must be >= 1
    [{ n: 1, bpm: 0, deviation: null }], // bpm must be > 0
    [{ n: 1, bpm: 'x', deviation: null }], // bpm must be numeric
    [{ n: 2, bpm: 100, deviation: null }], // sequence must start at 1
    [{ n: 1, bpm: 100, deviation: null }, { n: 3, bpm: 100, deviation: 0 }], // gap
    [{ n: 1, bpm: 100, deviation: null }, { n: 2 }], // missing second row values
  ];
  for (const junk of junkBatches) {
    assert(engine.setSeries(junk) === false, `junk batch rejected: ${JSON.stringify(junk)}`);
  }
  const after = engine.getState();
  assert(after.referenceBpm === before.referenceBpm, 'state untouched by rejected batches');
});

test('setSeries: a restored list keeps accepting new compared series', () => {
  const engine = createTempoEngine();
  assert(engine.setSeries([{ n: 1, bpm: 120, deviation: null }]) === true);
  engine.tap(0);
  engine.tap(600); // 100 BPM — deviates -20 from the 120 reference
  engine.tick(3600);
  const state = engine.getState();
  assert(state.series.length === 2, 'the restored reference counts');
  assert(state.series[1].deviation === -20, 'deviation measured against the restored reference');
});

report('onboarding');
