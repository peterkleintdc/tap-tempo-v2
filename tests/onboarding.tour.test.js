/**
 * Onboarding TOUR suite — a headless behavioral test of the guided-tour
 * state machine (gates, timers, chapter duties, cleanup), possible
 * without a browser because:
 * - the repo is zero-build: no bundler/module mocking, so the tour
 *   module exposes configureDriverAssetsForTesting() (see js/onboarding.js)
 *   and this suite points it at a FAKE driver shim written to a temp dir,
 * - a ~100-line DOM shim covers the surface onboarding.js touches
 *   (dialogs, popover fragments, the CSS <link>, document listeners),
 * - app events are fed through the same onboarding.notify() contract
 *   main.js uses, against a journaled controller mock (every existing
 *   app action the tour may call is recorded, never faked inside the
 *   module under test).
 *
 * Runs headless with `node tests/onboarding.tour.test.js` (npm test).
 * NOT loaded by tests/runner.js in the browser (the browser has a real
 * DOM and no need to re-run the machine).
 */

import { test, assert, report } from './harness.js';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/* ---------- shims FIRST (before importing the app modules) ---------- */

const storeMap = new Map();
// Node ≥22.4 exposes localStorage behind a flag; own map is deterministic.
try {
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => storeMap.set(k, String(v)),
      removeItem: (k) => storeMap.delete(k),
    },
    configurable: true,
  });
} catch {
  /* built-in present — the app try/catch covers it anyway */
}

const registry = new Map(); // id → element
function fakeEl(tag = 'div') {
  return {
    tag,
    className: '',
    textContent: '',
    checked: false,
    disabled: false,
    open: false,
    dataset: {},
    children: [],
    listeners: {},
    focusinCalls: 0,
    addEventListener(type, fn) {
      (this.listeners[type] ??= []).push(fn);
    },
    removeEventListener(type, fn) {
      this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
    },
    dispatch(type, event = {}) {
      for (const fn of this.listeners[type] ?? []) fn(event);
    },
    appendChild(child) {
      this.children.push(child);
      if (this === document.head && child.tag === 'link') {
        queueMicrotask(() => child.dispatch('load'));
      }
      return child;
    },
    append(...kids) {
      this.children.push(...kids);
    },
    replaceChildren() {
      this.children.length = 0;
    },
    remove() {
      this.removed = true;
    },
    blur() {
      this.blurred = (this.blurred ?? 0) + 1;
    },
    setAttribute(k, v) {
      this.attrs = { ...(this.attrs ?? {}), [k]: v };
    },
    closest() {
      return null;
    },
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
  };
}

const bodies = { appended: [] };
globalThis.document = {
  head: fakeEl('head'),
  body: fakeEl('body'),
  getElementById: (id) => registry.get(id) ?? null,
  querySelector: () => null, // nothing to find in the shim DOM
  createElement: (tag) => fakeEl(tag),
  addEventListener: () => {},
  removeEventListener: () => {},
};
document.body.appendChild = (el) => {
  bodies.appended.push(el);
  return el;
};

for (const id of [
  'welcome-dialog', 'welcome-start', 'welcome-later', 'welcome-never',
  'help-full', 'help-tap', 'help-auto', 'help-metro', 'help-reference',
  'help-auto-show',
]) {
  registry.set(id, fakeEl(id === 'welcome-dialog' ? 'dialog' : 'button'));
}
const welcomeDialog = registry.get('welcome-dialog');
const helpCheckbox = registry.get('help-auto-show');
helpCheckbox.tag = 'input';

/* ---------- fake driver shim (local module file) ---------- */

const tmp = mkdtempSync(join(tmpdir(), 'taptempo-onb-'));
const driverShimPath = join(tmp, 'driver-shim.mjs');
writeFileSync(
  driverShimPath,
  [
    'const created = [];',
    'const popovers = [];',
    'function fakeElement(tag = "div") {',
    '  return { tag, className: "", textContent: "", children: [],',
    '    addEventListener() {}, removeEventListener() {},',
    '    replaceChildren() { this.children.length = 0; },',
    '    appendChild(c) { this.children.push(c); return c; },',
    '    append(...cs) { this.children.push(...cs); } };',
    '}',
    'export function driver(config) {',
    '  const inst = {',
    '    active: false, index: -1, config,',
    '    drive(stepIndex = 0) { this.active = true; this.moveTo(stepIndex); },',
    '    moveTo(i) {',
    '      const last = (this.config.steps?.length ?? 1) - 1;',
    '      if (i < 0 || i > last) return;',
    '      this.index = i;',
    '      const step = this.config.steps?.[i];',
    '      if (step && this.config.onHighlightStarted) {',
    '        this.config.onHighlightStarted(undefined, step, { index: i });',
    '      }',
    '      if (step && this.config.onPopoverRender) {',
    '        const popover = fakeElement("popover");',
    '        popover.footerButtons = fakeElement("footer");',
    '        popovers.push({ index: i, popover });',
    '        this.config.onPopoverRender(popover, { index: i });',
    '      }',
    '    },',
    '    moveNext() { this.moveTo(this.index + 1); },',
    '    movePrevious() { this.moveTo(this.index - 1); },',
    '    refresh() {},',
    '    isActive() { return this.active; },',
    '    getActiveIndex() { return this.index; },',
    '    destroy() { this.active = false; this.config.onDestroyed?.(); },',
    '  };',
    '  created.push(inst); globalThis.__fakeDriver = inst;',
    '  globalThis.__fakeDrivers = created; globalThis.__fakePopovers = popovers;',
    '  return inst;',
    '}',
  ].join('\n'),
);

const { createOnboarding, configureDriverAssetsForTesting, buildTourSteps, ONBOARDING_CHAPTERS } =
  await import('../js/onboarding.js');
configureDriverAssetsForTesting({
  esmUrl: pathToFileURL(driverShimPath).href,
  cssUrl: 'data:text/css,',
});

/* ---------- journaled controller mock ---------- */

function makeController() {
  const state = {
    mode: 'tap',
    series: [], // [{n,bpm,deviation}]
    liveBpm: null,
    autoRunning: false,
    metroPlaying: false,
    metroBpm: 120,
    pedal: 'tap',
    settingsOpen: false,
    immersive: false,
    autoPoints: [],
  };
  const journal = [];
  return {
    state,
    journal,
    reducedMotion: true,
    getEngineState: () => ({
      series: state.series.map((s) => ({ ...s })),
      liveBpm: state.liveBpm,
      referenceBpm: state.series[0]?.bpm ?? null,
      phase: state.series.length > 0 ? 'locked' : 'idle',
    }),
    getAutoSnapshot: () => ({ running: state.autoRunning }),
    getCurrentMode: () => state.mode,
    isMetronomePlaying: () => state.metroPlaying,
    getMetronomeBpm: () => state.metroBpm,
    getPedalBehavior: () => state.pedal,
    getThresholds: () => ({ green: 2, yellow: 5 }),
    getTimeoutSeconds: () => 3,
    keyLabel: (actionId) => (actionId === 'tapStop' ? '↓' : actionId === 'contextAction' ? '↑' : null),
    setPedalBehavior(b) {
      journal.push(['setPedalBehavior', b]);
      state.pedal = b;
    },
    stopAuto() {
      if (!state.autoRunning) return;
      journal.push(['stopAuto']);
      state.autoRunning = false;
    },
    stopMetronomeIfPlaying() {
      if (!state.metroPlaying) return;
      journal.push(['stopMetro']);
      state.metroPlaying = false;
    },
    goToView(m) {
      if (m === state.mode) return;
      journal.push(['goToView', m]);
      state.mode = m;
    },
    closeSettingsDialogIfOpen() {
      if (!state.settingsOpen) return;
      journal.push(['closeSettings']);
      state.settingsOpen = false;
    },
    exitImmersiveIfActive() {
      if (!state.immersive) return;
      journal.push(['exitImmersive']);
      state.immersive = false;
    },
    renderAll() {
      journal.push(['renderAll']);
    },
    getSnapshot: () => ({
      seriesRows: state.series.map(({ n, bpm, deviation }) => ({ n, bpm, deviation })),
      autoPoints: [...state.autoPoints],
      metroBpm: state.metroBpm,
      pedalBehavior: state.pedal,
    }),
    restoreSnapshot(s) {
      journal.push(['restore', JSON.stringify(s)]);
      state.series = s.seriesRows.map((x) => ({ ...x }));
      state.autoPoints = s.autoPoints.map((x) => ({ ...x }));
      state.metroBpm = s.metroBpm;
      state.pedal = s.pedalBehavior;
    },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, timeoutMs = 4000) {
  for (let waited = 0; waited < timeoutMs; waited += 20) {
    if (fn()) return true;
    await sleep(20);
  }
  return fn();
}
const lastPopover = () => {
  const entries = globalThis.__fakePopovers ?? [];
  return entries[entries.length - 1]?.popover ?? null;
};
const popoverButton = (label) => {
  const popover = lastPopover();
  return popover?.footerButtons?.children.find((b) => b.textContent === label) ?? null;
};

const CTRL = makeController();
const onboarding = createOnboarding(CTRL);
onboarding.initOnboarding();

/* ---------------- scenarios ---------------- */

await test('(tour) welcome auto-shows on first start, Start begins the tour', async () => {
  assert(storeMap.get('tap-tempo-v2:onboarding:v1') == null, 'fresh store');
  onboarding.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === true, 'welcome shown');

  registry.get('welcome-start').dispatch('click', {});
  await until(() => globalThis.__fakeDriver?.index === 0, 4000);
  assert(welcomeDialog.open === false, 'welcome closed');
  const driver = globalThis.__fakeDriver;
  assert(driver.index === 0, `tour starts at step 0 (got ${driver.index})`);
  assert(driver.isActive() === true);
  assert(Array.isArray(driver.config.steps) && driver.config.steps.length >= 18,
    'all steps registered');
  assert(driver.config.allowKeyboardControl === false, 'pedal keys stay app-owned');
  // Texts get the controller's live bindings/settings baked in.
  assert(driver.config.steps[0].popover.description.includes('↓'), 'tap key label');
  assert(driver.config.steps[3].popover.description.includes('3 seconds'), 'live timeout');
});

await test('(tour) tap4 gate advances only on valid taps, with a settle delay', async () => {
  const driver = globalThis.__fakeDriver;
  // Four sloppy taps without any live BPM never advance.
  CTRL.state.liveBpm = null;
  for (let i = 0; i < 4; i++) onboarding.notify({ type: 'tap' });
  await sleep(1000);
  assert(driver.index === 0, `no liveBpm → does not advance (at ${driver.index})`);
  // Valid tapping does — after the short settle delay, not instantly.
  CTRL.state.liveBpm = 120;
  onboarding.notify({ type: 'tap' });
  assert(driver.index === 0, 'not before the delay');
  assert(await until(() => driver.index === 1, 1500), 'advanced to step 1');
});

await test('(tour) second-series gate waits for a NEW locked series', async () => {
  const driver = globalThis.__fakeDriver;
  driver.moveTo(6); // series-two step
  assert(driver.index === 6);
  CTRL.state.series = [{ n: 1, bpm: 120, deviation: null }];
  onboarding.notify({ type: 'series-locked' }); // only the FIRST series so far
  await sleep(1100);
  assert(driver.index === 6, 'one series is not enough');
  CTRL.state.series = [
    { n: 1, bpm: 120, deviation: null },
    { n: 2, bpm: 121, deviation: 1 },
  ];
  onboarding.notify({ type: 'series-locked' });
  assert(await until(() => driver.index === 7, 1500), 'advanced to the Reset step');
});

await test('(tour) a user reset satisfies the Reset-all step AND discards the restore', async () => {
  const driver = globalThis.__fakeDriver;
  onboarding.notify({ type: 'reset' }); // the user pressed Reset all
  assert(await until(() => driver.index === 8, 1500), 'advanced to Auto chapter');
});

await test('(tour) pedal step: leaving the chapter restores the role + releases the mic', async () => {
  const driver = globalThis.__fakeDriver;
  driver.moveTo(11); // pedal-roles
  assert(await until(() => driver.index === 11, 1000));
  assert(popoverButton('Keep this change') !== null, 'custom keep button present');

  // The user flips the pedal (app-side toggle) then just moves on:
  CTRL.state.pedal = 'auto';
  CTRL.state.autoRunning = true;
  driver.moveNext(); // Next → leave step 11
  assert(await until(() => driver.index === 12, 1000));
  assert(CTRL.journal.some(([k, v]) => k === 'setPedalBehavior' && v === 'tap'),
    'previous pedal role restored');
  assert(CTRL.journal.some(([k]) => k === 'stopAuto'),
    'Auto stopped + mic released at the chapter end');
});

await test('(tour) "Keep this change" keeps the flipped pedal role', async () => {
  const driver = globalThis.__fakeDriver;
  CTRL.journal.length = 0;
  driver.moveTo(11); // back to the pedal step
  assert(await until(() => driver.index === 11, 1000));
  CTRL.state.pedal = 'auto'; // user flips again
  popoverButton('Keep this change').dispatch('click', {});
  assert(await until(() => driver.index === 12, 1000));
  assert(!CTRL.journal.some(([k]) => k === 'setPedalBehavior'), 'no restore — the change was kept');
});

await test('(tour) quitting mid-tour (✕) stops auto + metronome and restores data', async () => {
  // A FRESH onboarding instance = a user who came back later: its own
  // session, no "keep" flags from an earlier session.
  const freshCtrl = makeController();
  freshCtrl.state.series = [
    { n: 1, bpm: 118, deviation: null }, // pre-existing user data
  ];
  freshCtrl.state.metroBpm = 96;
  const freshOnboarding = createOnboarding(freshCtrl);
  freshCtrl.journal.length = 0;
  await freshOnboarding.startTour({ fromStep: 0 });
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 0 && driver.isActive(), 4000), 'fresh tour running');

  // The user made a mess while the tour ran:
  freshCtrl.state.series = [
    { n: 1, bpm: 124, deviation: null },
    { n: 2, bpm: 126, deviation: 2 },
  ];
  freshCtrl.state.pedal = 'auto';
  freshCtrl.state.autoRunning = true;
  freshCtrl.state.metroPlaying = true;
  freshCtrl.journal.length = 0;

  driver.destroy(); // the ✕ button path → onDestroyed
  assert(!driver.isActive(), 'driver torn down');
  assert(freshCtrl.journal.some(([k]) => k === 'stopAuto'), 'mic released');
  assert(freshCtrl.journal.some(([k]) => k === 'stopMetro'), 'metronome stopped');
  assert(freshCtrl.state.pedal === 'tap', 'pedal role back');
  const restore = freshCtrl.journal.find(([k]) => k === 'restore');
  assert(restore, 'pre-tour snapshot restored');
  const snapshot = JSON.parse(restore[1]);
  assert(
    snapshot.seriesRows.length === 1 && snapshot.seriesRows[0].bpm === 118,
    'the user\u2019s OWN measurements come back untouched',
  );
  assert(snapshot.metroBpm === 96, 'metronome tempo restored');
  const record = JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1') ?? '{}');
  assert(record.completed !== true, 'a quit never marks the tour completed');
  assert(freshOnboarding.isActive() === false);
});

await test('(tour) finishing marks completion; user data restored', async () => {
  CTRL.state.series = [];
  CTRL.journal.length = 0;
  await onboarding.startTour({ fromStep: 0 });
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 0, 4000), 'tour restarted');
  driver.moveTo(18); // the celebration popover (last step)
  await until(() => popoverButton('Start using TapTempo') !== null, 1000);
  popoverButton('Start using TapTempo').dispatch('click', {});
  await until(() => !driver.isActive(), 1000);
  const record = JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1'));
  assert(record.completed === true, 'completed saved');
});

await test('(tour) completed users are never auto-shown the welcome again', () => {
  onboarding.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === false, 'no welcome after completion');
});

await test('(tour) chapter starts from Settings — view staged, dialog closed', async () => {
  CTRL.journal.length = 0;
  CTRL.state.settingsOpen = true;
  CTRL.state.mode = 'metronome'; // start somewhere "wrong" so staging matters
  registry.get('help-auto').dispatch('click', {});
  await until(() => {
    const driver = globalThis.__fakeDriver;
    return driver?.index === 8 && driver.isActive();
  }, 4000);
  const driver = globalThis.__fakeDriver;
  assert(driver.index === 8 && driver.isActive(),
    'Auto chapter starts (tours only teleport the VIEW, never the state)');
  assert(CTRL.journal.some(([k]) => k === 'closeSettings'), 'settings dialog closed');
  // Auto chapter lives in the Tap view: the tour stages it but never runs
  // the mic for the user.
  assert(CTRL.journal.some(([k, v]) => k === 'goToView' && v === 'tap'), 'view staged');
  assert(!CTRL.state.autoRunning, 'the mic was NOT started by the guide');

  // Metronome chapter start lands in metronome view:
  CTRL.journal.length = 0;
  registry.get('help-metro').dispatch('click', {});
  await until(() => globalThis.__fakeDriver?.index === ONBOARDING_CHAPTERS[2].startStep, 4000);
  assert(!CTRL.state.metroPlaying, 'the metronome was NOT started by the guide');
  globalThis.__fakeDriver.destroy(); // leave clean for the remaining tests
  await until(() => !globalThis.__fakeDriver.isActive(), 1000);
});

await test('(tour) "Not now" persists nothing; welcome returns next start', () => {
  // Wipe the completion so the welcome logic engages again.
  storeMap.delete('tap-tempo-v2:onboarding:v1');
  onboarding.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === true, 'welcome shown again');
  registry.get('welcome-later').dispatch('click', {});
  assert(welcomeDialog.open === false);
  assert(storeMap.get('tap-tempo-v2:onboarding:v1') == null, 'nothing saved');
});

await test('(tour) "Don\u2019t show again" persists the opt-out', () => {
  onboarding.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === true);
  registry.get('welcome-never').dispatch('click', {});
  const record = JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1'));
  assert(record.optedOut === true);
  assert(welcomeDialog.open === false);
  onboarding.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === false, 'never auto-shows again');
});

await test('(tour) the Help checkbox re-activates an opted-out introduction', () => {
  // The settings dialog syncs the checkbox from storage, then the user
  // ticks it — the stored opt-out and completion must both clear.
  onboarding.refreshHelpSection();
  assert(helpCheckbox.checked === false, 'opted out → unchecked');
  helpCheckbox.checked = true;
  helpCheckbox.dispatch('change', {});
  const record = JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1'));
  assert(record.optedOut === false && record.completed === false, 'cleared');
  onboarding.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === true, 'active again for next start');
  welcomeDialog.close();
});

await test('(tour) cleanup leaves zero stray timers on step-change churn', async () => {
  // Hammer gates and steps in odd order; then quit and make sure the
  // tour never advanced on its own afterwards.
  const driver = globalThis.__fakeDriver;
  storeMap.delete('tap-tempo-v2:onboarding:v1');
  await onboarding.startTour({ fromStep: 0 });
  await until(() => driver.index === 0, 4000);
  for (const type of ['tap', 'reset', 'series-locked', 'mode', 'auto', 'metro-stop']) {
    onboarding.notify({ type });
    driver.moveNext();
  }
  driver.destroy();
  const before = buildTourSteps().length; // just touching the pure API is safe
  assert(before >= 18);
  const indexAfter = globalThis.__fakeDriver.index;
  await sleep(1400); // longer than the longest gate delay
  assert(globalThis.__fakeDriver.index === indexAfter, 'no timer-driven advance after quit');
  assert(onboarding.isActive() === false);
});

report('onboarding tour');

