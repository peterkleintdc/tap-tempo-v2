/**
 * Onboarding v2 suite — the PURE parts:
 * - the versioned onboarding record (completed / optedOut / controlMethod),
 * - planRestore(): the data-isolation rule around tour measurements,
 * - buildTourSteps(): the step script per control method (state-aware
 *   texts are functions reading live state — only shapes are pinned here),
 * - chapterIndex(): derived chapter table (no hardcoded step numbers).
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
import { planRestore, buildTourSteps, chapterIndex, ONBOARDING_CHAPTERS } from '../js/onboarding.js';

/* ---------------- onboarding storage record ---------------- */

test('onboarding state: junk input falls back to defaults', () => {
  for (const junk of [null, undefined, 'yes', 41, [], true, { completed: 'true', optedOut: 1 }]) {
    const parsed = parseOnboardingState(junk);
    assert(
      parsed.completed === false && parsed.optedOut === false &&
        parsed.controlMethod === 'touchscreen',
      `junk ${JSON.stringify(junk)} must sanitize to defaults, got ${JSON.stringify(parsed)}`,
    );
  }
});

test('onboarding state: controlMethod whitelist — unknown values fall back', () => {
  assert(parseOnboardingState({ controlMethod: 'pedals' }).controlMethod === 'pedals');
  assert(parseOnboardingState({ controlMethod: 'keyboard' }).controlMethod === 'keyboard');
  assert(parseOnboardingState({ controlMethod: 'joystick' }).controlMethod === 'touchscreen',
    'a non-whitelisted method never enters the state');
});

test('onboarding state: strict booleans survive', () => {
  assert(parseOnboardingState({ completed: true }).completed === true);
  assert(parseOnboardingState({ completed: true }).optedOut === false);
  assert(parseOnboardingState({ optedOut: true, completed: true }).optedOut === true);
});

test('onboarding state: blocked storage fails silent to defaults', () => {
  // No localStorage in the headless runner (Node) — must never throw.
  const state = loadOnboardingState();
  assert(state.completed === false && state.optedOut === false);
  assert(state.controlMethod === 'touchscreen');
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

test('planRestore: the user must explicitly keep practice changes to skip restoring', () => {
  assert(planRestore(SNAPSHOT, true) === 'discard');
});

/* ---------------- tour script per control method ---------------- */

test('tour script: step counts per control method (final bubble included)', () => {
  assert(buildTourSteps().length === 22, 'touchscreen: 21 workflow steps + final');
  assert(buildTourSteps({ controlMethod: 'keyboard' }).length === 24, 'keyboard: + shortcuts chapter');
  assert(buildTourSteps({ controlMethod: 'pedals' }).length === 27, 'pedals: + setup chapter');
});

test('tour script: touch texts never mention pedals; pedal texts do the setup', () => {
  const touch = buildTourSteps();
  for (const [index, step] of touch.entries()) {
    const text = `${step.title} ${step.description} ${step.task ?? ''}`.toLowerCase();
    assert(!text.includes('pedal'), `touchscreen step ${index} must not mention pedals: "${text}"`);
  }
  const pedals = buildTourSteps({ controlMethod: 'pedals' });
  const pairing = pedals.find((s) => s.id === 'ped-connect');
  assert(pairing, 'pedals tail exists');
  assert(pairing.description.toLowerCase().includes('pair'), 'pairing is explained');
  assert(pedals.find((s) => s.id === 'ped-practice').checklist?.length === 5,
    'the practice step has its 5-item checklist');
});

test('tour script: keyboard texts embed the ACTUAL configured keys', () => {
  const keys = buildTourSteps({
    controlMethod: 'keyboard',
    tapKey: 'SPC',
    contextKey: 'K',
    prevKey: 'N',
    nextKey: 'M',
    autoKey: 'Z',
    resetKey: 'X',
  });
  const overview = keys.find((s) => s.id === 'keys-overview');
  assert(overview.description.includes('SPC') && overview.description.includes('K'),
    'tap/context keys read live');
  assert(overview.description.includes('Z') && overview.description.includes('X'),
    'auto/reset keys read live');
  assert(overview.description.includes('N') && overview.description.includes('M'),
    'view keys read live');
});

test('chapter table: start indexes are DERIVED per control method', () => {
  const touch = buildTourSteps();
  assert(chapterIndex(touch, 'tap') === 0);
  assert(chapterIndex(touch, 'auto') === 9, 'after the 9 tap-chapter steps');
  assert(chapterIndex(touch, 'metronome') === 13, 'after the 4 auto steps');
  assert(chapterIndex(touch, 'reference') === 19, 'after the 6 metronome steps');
  assert(chapterIndex(touch, 'pedals') === null, 'no pedals chapter for touch users');
  const pedals = buildTourSteps({ controlMethod: 'pedals' });
  assert(chapterIndex(pedals, 'pedals') === 21, 'pedal tail starts right after the main flow');
  const keys = buildTourSteps({ controlMethod: 'keyboard' });
  assert(chapterIndex(keys, 'keys') === 21);
});

test('chapter table: every main chapter id has a Help label', () => {
  const ids = ONBOARDING_CHAPTERS.map((c) => c.id);
  for (const required of ['tap', 'auto', 'metronome', 'reference', 'pedals', 'keys']) {
    assert(ids.includes(required), `${required} present`);
  }
  for (const chapter of ONBOARDING_CHAPTERS) {
    assert(typeof chapter.label === 'string' && chapter.label.length > 0, `${chapter.id} label`);
  }
});

test('tour script: interactive steps carry a task; explanatory steps none', () => {
  for (const [index, step] of buildTourSteps().entries()) {
    if (step.gate || step.checklist) {
      assert(typeof step.task === 'string' && step.task.length > 0, `step ${index} task`);
    } else {
      // No green check without an actual task to complete.
      assert(step.task === undefined, `step ${index} is explanatory: no task`);
    }
  }
});

test('tour script: unique gates + the state-aware completion map', () => {
  const steps = buildTourSteps();
  const gateIds = steps.map((s) => s.gate).filter(Boolean);
  assert(new Set(gateIds).size === gateIds.length, 'gate ids are unique');
  // The two-phase steer confirmation and state-aware texts are functions:
  const steer = steps.find((s) => s.id === 'auto-steer');
  assert(typeof steer.done === 'function', 'steer done adapts (taps vs confirmed)');
  assert(typeof steps.find((s) => s.id === 'tap-first').done === 'function',
    'first measurement reports the REAL bpm');
  assert(typeof steps.find((s) => s.id === 'compare-reference').done === 'function',
    'compare reports ref/measured/deviation');
  assert(typeof steps.find((s) => s.id === 'bpm-display').describe === 'function',
    'bpm display text is state-aware');
});

test('tour script: metronome + return chapters keep the page interactive', () => {
  const steps = buildTourSteps();
  for (const step of steps) {
    const interactive =
      step.chapter === 'metronome' ||
      step.chapter === 'reference' ||
      // Help-Auto-with-tap: the tap area stays fully interactive and the
      // popover must not block touches anywhere near it.
      step.id === 'auto-steer' || step.element === '#graph';
    assert(Boolean(step.allowPageInteraction) === interactive,
      `${step.id ?? 'final'} page interaction must be ${interactive}`);
  }
});

test('tour script: final bubble closes the story; no element, last position', () => {
  const steps = buildTourSteps();
  const finals = steps.filter((s) => s.element === undefined && !s.chapter);
  assert(finals.length === 1 && finals[0] === steps[steps.length - 1], 'single centered final');
  assert(finals[0].description.includes('transfer tempo'), 'completion text complete');
});

report('onboarding');
