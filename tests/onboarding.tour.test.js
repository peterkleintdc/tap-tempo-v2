/**
 * Onboarding v2 TOUR suite — a headless behavioral test of the guided-tour
 * state machine (gates, state-aware texts, checklists, chapter duties,
 * cleanup), possible without a browser because:
 * - the repo is zero-build: no bundler/module mocking, so the tour module
 *   exposes configureDriverAssetsForTesting() (see js/onboarding.js) and
 *   this suite points it at a FAKE driver shim written to a temp dir,
 * - a DOM shim covers the surface onboarding.js touches (dialogs, popover
 *   fragments, the CSS <link>, document listeners),
 * - app events are fed through the SAME onboarding.notify() contract
 *   main.js uses, against a journaled controller mock — the mock models
 *   exactly what the real wiring reports (mode flips, metro events, key
 *   codes, auto snapshots).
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
const documentListeners = new Map();
function fakeEl(tag = 'div') {
  const el = {
    tagName: tag,
    className: '',
    children: [],
    listeners: {},
    dataset: {},
    open: false,
    checked: false,
    classList: {
      add(...cls) {
        for (const c of cls) el._classes.add(c);
      },
      remove(...cls) {
        for (const c of cls) el._classes.delete(c);
      },
      contains(c) {
        return el._classes.has(c);
      },
    },
    _classes: new Set(),
    addEventListener(type, fn) {
      (this.listeners[type] ??= []).push(fn);
    },
    removeEventListener(type, fn) {
      this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
    },
    dispatch(type, event = {}) {
      for (const fn of this.listeners[type] ?? []) fn({ currentTarget: this, ...event });
    },
    appendChild(child) {
      this.children.push(child);
      child.parentElement = this;
      if (this === document.head && child.tagName === 'link') {
        queueMicrotask(() => child.dispatch('load'));
      }
      return child;
    },
    append(...kids) {
      for (const kid of kids) this.appendChild(kid);
    },
    insertBefore(child, ref) {
      const i = this.children.indexOf(ref);
      if (i === -1) this.appendChild(child);
      else {
        this.children.splice(i, 0, child);
        child.parentElement = this;
      }
      return child;
    },
    replaceChildren() {
      this.children.length = 0;
    },
    remove() {
      const parent = this.parentElement;
      if (parent?.children?.includes(this)) {
        parent.children.splice(parent.children.indexOf(this), 1);
      }
      this.removed = true;
    },
    blur() {
      this.blurred = (this.blurred ?? 0) + 1;
    },
    focus() {},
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
  // Real-DOM textContent semantics: setting replaces all children with a
  // text node; reading on a parent concatenates the descendants.
  let ownText = '';
  Object.defineProperty(el, 'textContent', {
    get() {
      if (!el.children.length) return ownText;
      return el.children.map((c) => c.textContent).join('');
    },
    set(value) {
      ownText = value;
      el.children.length = 0;
    },
    configurable: true,
  });
  return el;
}

globalThis.document = {
  head: fakeEl('head'),
  body: fakeEl('body'),
  getElementById: (id) => registry.get(id) ?? null,
  querySelector: () => null, // nothing to find in the shim DOM
  createElement: (tag) => fakeEl(tag),
  addEventListener: (type, fn) => {
    if (!documentListeners.has(type)) documentListeners.set(type, new Set());
    documentListeners.get(type).add(fn);
  },
  removeEventListener: (type, fn) => documentListeners.get(type)?.delete(fn),
};
document.body.appendChild = (el) => {
  document.body.children.push(el);
  return el;
};

for (const id of [
  'welcome-dialog', 'welcome-start', 'welcome-later', 'welcome-never', 'welcome-continue', 'welcome-method',
  'welcome-method-touchscreen', 'welcome-method-keyboard', 'welcome-method-pedals',
  'help-section',
  'help-full', 'help-tap', 'help-auto', 'help-metro', 'help-reference',
  'help-pedals', 'help-keys',
  'help-method-touchscreen', 'help-method-keyboard', 'help-method-pedals',
  'help-auto-show',
]) {
  registry.set(id, fakeEl(id === 'welcome-dialog' ? 'dialog' : 'button'));
}
const welcomeDialog = registry.get('welcome-dialog');
const helpCheckbox = registry.get('help-auto-show');
helpCheckbox.tagName = 'INPUT';

/* ---------- fake driver shim (local module file) ---------- */

const tmp = mkdtempSync(join(tmpdir(), 'taptempo-onb-'));
const driverShimPath = join(tmp, 'driver-shim.mjs');
writeFileSync(
  driverShimPath,
  [
    'const created = [];',
    'const popovers = [];',
    'function fakeElement(tag = "div") {',
    '  const el = { tagName: tag, className: "", children: [],',
    '    listeners: {}, dataset: {},',
    '    classList: {',
    '      add(...cls) { for (const c of cls) el._classes.add(c); },',
    '      remove(...cls) { for (const c of cls) el._classes.delete(c); },',
    '      contains(c) { return el._classes.has(c); },',
    '    },',
    '    _classes: new Set(),',
    '    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },',
    '    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn); },',
    '    blur() {},',
    '    dispatch(type, event) { for (const fn of this.listeners[type] ?? []) fn(event); },',
    '    replaceChildren() { this.children.length = 0; },',
    '    appendChild(c) { this.children.push(c); c.parentElement = this; return c; },',
    '    append(...cs) { for (const c of cs) this.appendChild(c); },',
    '    insertBefore(c, ref) {',
    '      const i = this.children.indexOf(ref);',
    '      if (i === -1) this.appendChild(c);',
    '      else { this.children.splice(i, 0, c); c.parentElement = this; }',
    '      return c;',
    '    },',
    '  };',
    '  let ownText = "";',
    '  Object.defineProperty(el, "textContent", {',
    '    get() {',
    '      if (!el.children.length) return ownText;',
    '      return el.children.map((c) => c.textContent).join("");',
    '    },',
    '    set(v) { ownText = v; el.children.length = 0; },',
    '    configurable: true,',
    '  });',
    '  return el;',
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
    '        // Same shape AND same ownership as the real driver 1.14:',
    '        // wrapper > [title, description, footer > [progress, nav]],',
    '        // and the nav container (footerButtons) HOLDS the built-in',
    '        // Back/Next buttons — the container custom buttons join.',
    '        const wrapper = fakeElement("popover");',
    '        const title = fakeElement("title");',
    '        const description = fakeElement("description");',
    '        const footer = fakeElement("footer");',
    '        const progress = fakeElement("progress");',
    '        const nav = fakeElement("nav");',
    '        const shown = new Set(step.popover?.showButtons ?? ["next", "previous", "close"]);',
    '        if (shown.has("previous")) {',
    '          const prev = fakeElement("button");',
    '          prev.className = "driver-popover-prev-btn driver-popover-footer-btn";',
    '          prev.addEventListener("click", () => inst.movePrevious());',
    '          nav.appendChild(prev);',
    '        }',
    '        if (shown.has("next")) {',
    '          const next = fakeElement("button");',
    '          next.className = "driver-popover-next-btn driver-popover-footer-btn";',
    '          next.addEventListener("click", () => inst.moveNext());',
    '          nav.appendChild(next);',
    '        }',
    '        footer.appendChild(progress);',
    '        footer.appendChild(nav);',
    '        wrapper.appendChild(title);',
    '        wrapper.appendChild(description);',
    '        wrapper.appendChild(footer);',
    '        const popover = wrapper;',
    '        popover.wrapper = wrapper;', // real driver exposes it (PopoverDOM)
    '        popover.title = title;',
    '        popover.description = description;',
    '        popover.footer = footer;',
    '        popover.progress = progress;',
    '        popover.footerButtons = nav;',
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

const { createOnboarding, configureDriverAssetsForTesting, buildTourSteps } =
  await import('../js/onboarding.js');
const { parseOnboardingState } = await import('../js/settings.js');
configureDriverAssetsForTesting({
  esmUrl: pathToFileURL(driverShimPath).href,
  cssUrl: 'data:text/css,',
});

/* ---------- journaled controller mock (the real wiring contract) ------ */

function makeController() {
  const state = {
    mode: 'tap',
    series: [], // [{n,bpm,deviation}]
    liveBpm: null,
    tapCount: 0,
    autoRunning: false,
    autoStatus: 'off',
    autoConfidence: null,
    autoDisplay: null,
    analyzedBpm: 120,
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
    getEngineState: () => {
      const last = state.series.length > 0 ? state.series[state.series.length - 1] : null;
      return {
        series: state.series.map((s) => ({ ...s })),
        liveBpm: state.liveBpm,
        tapCount: state.tapCount,
        referenceBpm: state.series[0]?.bpm ?? null,
        lastSeries: last ? { ...last } : null,
        // The mock's phase: 'tapping' while a series is open (tapping flag
        // set by scenarios), else 'locked' once any series exists.
        phase: state.tapping ? 'tapping' : state.series.length > 0 ? 'locked' : 'idle',
      };
    },
    getAutoSnapshot: () => ({
      running: state.autoRunning,
      status: state.autoStatus,
      confidence: state.autoConfidence,
      display: state.autoDisplay,
      analyzedBpm: state.analyzedBpm,
    }),
    getCurrentMode: () => state.mode,
    isMetronomePlaying: () => state.metroPlaying,
    getMetronomeBpm: () => state.metroBpm,
    getPedalBehavior: () => state.pedal,
    getThresholds: () => ({ green: 2, yellow: 5 }),
    getTimeoutSeconds: () => 3,
    keyLabel: (actionId) =>
      ({ tapStop: '↓', contextAction: '↑', prevView: '←', nextView: '→', toggleAuto: 'A', resetAll: 'R' })[actionId] ?? null,
    setPedalBehavior(b) {
      journal.push(['setPedalBehavior', b]);
      state.pedal = b;
    },
    stopAuto() {
      if (!state.autoRunning) return;
      journal.push(['stopAuto']);
      state.autoRunning = false;
      state.autoStatus = 'off';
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
const taskEls = () => {
  const popover = lastPopover();
  return {
    task: popover?.children.find((el) => el.className === 'tt-tour-task') ?? null,
    status: popover?.children.find((el) => el.className === 'tt-tour-status') ?? null,
  };
};
const checkRows = () => {
  const popover = lastPopover();
  const list = popover?.children.find((el) => el.className === 'tt-tour-checklist');
  return list?.children ?? [];
};
const skipLink = () => {
  const popover = lastPopover();
  return popover?.footer?.children.find((el) => el.className === 'tt-tour-link') ?? null;
};
const navBtn = (kind) => {
  const cls = kind === 'next' ? 'driver-popover-next-btn' : 'driver-popover-prev-btn';
  const popover = lastPopover();
  return popover?.footerButtons?.children.find((b) => b.className.includes(cls)) ?? null;
};
/** last step index — always derived (§5: never hardcode step counts). */
const finalIndexFor = (method) => buildTourSteps({ controlMethod: method }).length - 1;

const CTRL = makeController();
const onboarding = createOnboarding(CTRL);
onboarding.initOnboarding();

/* ---------------- scenarios ---------------- */
const stepId = (id, method = 'touchscreen') =>
  buildTourSteps({ controlMethod: method }).findIndex((s) => s.id === id);

/** Fresh instance + controller per scenario: no cross-test state. Also
    wipes the onboarding store so the storage assertions are exact. */
async function freshTour({ method = 'touchscreen', fromStep = 0, chapter, initial } = {}) {
  storeMap.set(
    'tap-tempo-v2:onboarding:v1',
    JSON.stringify({ completed: false, optedOut: false, controlMethod: method }),
  );
  const ctrl = makeController();
  Object.assign(ctrl.state, initial);
  const onb = createOnboarding(ctrl);
  onb.initOnboarding();
  await onb.startTour(chapter ? { chapter, method } : { fromStep });
  const driver = globalThis.__fakeDriver;
  return { ctrl, onb, driver };
}

await test('(tour) welcome asks the control method; Start stores it and builds the tail', async () => {
  storeMap.delete('tap-tempo-v2:onboarding:v1');
  onboarding.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === true, 'welcome shown');
  assert(registry.get('welcome-method').hidden === true, 'methods follow the welcome screen');
  registry.get('welcome-continue').dispatch('click');
  assert(registry.get('welcome-method').hidden === false, 'Continue opens method selection');
  // Touchscreen is the DEFAULT selection; nothing persists until Start.
  registry.get('welcome-method-touchscreen').dispatch('click', {});
  assert(storeMap.get('tap-tempo-v2:onboarding:v1') == null, 'no write before Start');
  registry.get('welcome-method-pedals').dispatch('click', {});
  registry.get('welcome-start').dispatch('click', {});
  await until(() => globalThis.__fakeDriver?.index === 0, 4000);
  const record = parseOnboardingState(JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1')));
  assert(record.controlMethod === 'pedals', 'the welcome choice is stored');
  assert(globalThis.__fakeDriver.config.steps.length === 27,
    'pedal tail in place (21 + 5 + final)');
  globalThis.__fakeDriver.destroy();
  await until(() => !globalThis.__fakeDriver.isActive(), 1000);
});

await test('(tour) keyboard users get the shortcuts chapter; touch gets none', async () => {
  const keyboard = await freshTour({ method: 'keyboard', fromStep: 0 });
  assert(keyboard.driver.config.steps.length === 24, 'keyboard tail in place');
  keyboard.driver.destroy();
  const touch = await freshTour({ method: 'touchscreen', fromStep: 0 });
  assert(touch.driver.config.steps.length === 22, 'touch: no tail');
  // Page-level interactivity boundaries (metronome + return chapters and
  // the auto-steer tap surface): tabs, swipes and controls stay live there.
  const flags = touch.driver.config.steps.map((s) => s.allowPageInteraction === true);
  assert(flags[9] === false && flags[11] === true, 'auto steps dim except tap-steer');
  assert(flags.slice(13, 21).every(Boolean), 'metronome+return chapters fully interactive');
  touch.driver.destroy();
});

await test('(tour) chapter 1: first measurement completes IN PLACE with real values', async () => {
  const { ctrl, onb, driver } = await freshTour({ fromStep: 0 });
  ctrl.state.liveBpm = null;
  ctrl.state.tapCount = 4;
  onb.notify({ type: 'tap' });
  assert(taskEls().status.classList.contains('tt-done') === false, 'no ✓ without a read');
  ctrl.state.liveBpm = 112;
  onb.notify({ type: 'tap' });
  assert(driver.index === 0, 'no automatic transition');
  assert(taskEls().status.classList.contains('tt-done'), '✓ shown');
  assert(taskEls().status.textContent.includes('112 BPM'),
    `real measured value (got: ${taskEls().status.textContent})`);
  driver.destroy();
});

await test('(tour) chapter 1: second series ignores FIRST-series taps', async () => {
  const { ctrl, onb, driver } = await freshTour({
    fromStep: 2,
    initial: { series: [{ n: 1, bpm: 112, deviation: null }] },
  });
  assert(taskEls().status.classList.contains('tt-done'), 'existing first series acknowledged on entry');
  assert(taskEls().task.hidden === true, 'does not ask the user to wait again');
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 3, 500), 'Next → second measurement');

  // Skipping the lock step doesn't make four first-series taps a second measurement.
  ctrl.state.series = [];
  ctrl.state.tapping = true;
  ctrl.state.tapCount = 4;
  ctrl.state.liveBpm = 112;
  onb.notify({ type: 'tap' });
  assert(taskEls().status.classList.contains('tt-done') === false,
    'first-series taps do not count');
  // Four NEW taps (engine reports tapping) complete it:
  ctrl.state.series = [{ n: 1, bpm: 112, deviation: null }];
  ctrl.state.tapCount = 4;
  ctrl.state.liveBpm = 114;
  onb.notify({ type: 'tap' });
  assert(driver.index === 3, 'no automatic advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ second series started');

  // And if the second series ALREADY exists, arriving at the lock step
  // shows completion immediately (state-aware, §9):
  ctrl.state.series = [
    { n: 1, bpm: 112, deviation: null },
    { n: 2, bpm: 114, deviation: 2 },
  ];
  driver.moveTo(4);
  assert(taskEls().status.classList.contains('tt-done'), '✓ second locked');
  // The history step lists the ACTUAL series values:
  driver.moveTo(5);
  assert(lastPopover().description.textContent.includes('#1: 112 BPM (reference)') &&
    lastPopover().description.textContent.includes('#2: 114 BPM (+2)'),
    `real history (got: ${lastPopover().description.textContent})`);
  driver.destroy();
});

await test('(tour) chapter 2: auto start, status text, steering upgrade, stop', async () => {
  const { ctrl, onb, driver } = await freshTour({ fromStep: 9 }); // auto-start
  assert(taskEls().status.classList.contains('tt-done') === false, 'not started yet');
  ctrl.state.autoRunning = true;
  ctrl.state.autoStatus = 'listening';
  ctrl.journal.length = 0;
  onb.notify({ type: 'auto' });
  assert(driver.index === 9, 'no advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ Auto is listening');

  driver.moveTo(10); // result: state-aware status text, REAL reading completes
  assert(driver.index === 10);
  assert(taskEls().status.classList.contains('tt-done') === false, 'no reading yet');
  ctrl.state.autoStatus = 'settling';
  ctrl.state.autoConfidence = 0.62;
  ctrl.state.autoDisplay = { bpm: 120, viaTap: false };
  onb.notify({ type: 'auto-reading' });
  assert(taskEls().status.classList.contains('tt-done'), '✓ after a reading');
  assert(lastPopover().description.textContent.includes('Stabilizing') &&
    lastPopover().description.textContent.includes('62 %'),
    `status-aware text (got: ${lastPopover().description.textContent})`);

  driver.moveTo(11); // steer: two-phase confirmation
  onb.notify({ type: 'tap' });
  assert(taskEls().status.classList.contains('tt-done'), '✓ taps registered');
  assert(taskEls().status.textContent.includes('registered'), 'phase-1 text');
  ctrl.state.autoDisplay = { bpm: 120, viaTap: true };
  onb.notify({ type: 'auto-reading' });
  assert(taskEls().status.textContent.includes('registered'), 'guidance must actually change BPM');
  ctrl.state.autoDisplay = { bpm: 60, viaTap: true, label: '½ via tap' };
  onb.notify({ type: 'tap' });
  assert(driver.index === 11, 'upgrade never advances');
  assert(taskEls().status.textContent.includes('Auto adjusted'),
    'phase-2 only when actually applied');
  assert(taskEls().status.classList.contains('tt-done'), 'still completed');

  // Stop: the user stops Auto on the step (app stops + releases the mic);
  // the chapter-end duty must NOT restart it afterwards:
  ctrl.state.autoStatus = 'off';
  ctrl.state.autoRunning = false;
  onb.notify({ type: 'auto' });
  driver.moveTo(12); // auto-stop — stopped already → ✓ on entry
  assert(driver.index === 12);
  assert(taskEls().status.classList.contains('tt-done'), 'stop acknowledged');
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 13, 500), 'leaving chapter 2');
  assert(ctrl.state.autoRunning === false, 'mic state stays released at chapter end');
  driver.destroy();
});

await test('(tour) chapter 3: BPM entry, start/stop, tap-to-set — all state tasks', async () => {
  const { ctrl, onb, driver } = await freshTour({ fromStep: 14 });
  ctrl.state.mode = 'metronome'; // the user already navigated (staged)
  assert(driver.index === 14, 'entered at Set BPM');
  ctrl.state.metroBpm = 112;
  onb.notify({ type: 'metro-bpm' });
  assert(driver.index === 14, 'no advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ BPM entered');
  assert(taskEls().status.textContent.includes('112 BPM'), 'text reads the REAL metronome');

  driver.moveTo(15); // start
  ctrl.state.metroPlaying = true;
  onb.notify({ type: 'metro-start' }); // the app's real start event
  assert(await until(() => driver.index === 15, 500));
  assert(taskEls().status.classList.contains('tt-done'), '✓ playing');

  driver.moveTo(16); // stop
  assert(taskEls().status.classList.contains('tt-done') === false, 'still playing → open');
  ctrl.state.metroPlaying = false;
  onb.notify({ type: 'metro-stop' });
  assert(driver.index === 16, 'no advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ stopped');

  driver.moveTo(17); // tap a new tempo
  ctrl.state.metroBpm = 98;
  onb.notify({ type: 'metro-tap' });
  assert(driver.index === 17, 'no advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ tap tempo applied');
  assert(taskEls().status.textContent.includes('98 BPM'), 'real applied tempo');

  driver.moveTo(18); // start again
  ctrl.state.metroPlaying = true;
  onb.notify({ type: 'metro-start' });
  assert(driver.index === 18, 'no advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ playing the new tempo');
  driver.destroy();
});

await test('(tour) chapter 4: reference handoff + compared measurement', async () => {
  const { ctrl, onb, driver } = await freshTour({ fromStep: 19 });
  ctrl.state.mode = 'metronome';
  ctrl.state.metroPlaying = true;
  driver.moveTo(19);
  assert(await until(() => driver.index === 19, 500));
  assert(taskEls().status.classList.contains('tt-done') === false, 'task open');
  ctrl.state.mode = 'tap'; // the app handoff stops the click + seeds ref
  ctrl.state.metroPlaying = false;
  ctrl.state.metroBpm = 112;
  ctrl.state.series = [{ n: 1, bpm: 112, deviation: null }];
  onb.notify({ type: 'mode' });
  assert(!taskEls().status.classList.contains('tt-done'), 'a mere view change does not transfer a reference');
  onb.notify({ type: 'mode', handoffBpm: 112 });
  assert(driver.index === 19, 'no advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ reference transferred');
  assert(taskEls().status.textContent.includes('112 BPM'), 'REAL reference bpm');

  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 20, 500));
  assert(taskEls().status.classList.contains('tt-done') === false, 'compare open');
  ctrl.state.series = [
    { n: 1, bpm: 112, deviation: null },
    { n: 2, bpm: 109, deviation: -3 },
  ];
  onb.notify({ type: 'series-locked' });
  assert(driver.index === 20, 'no advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ compared');
  const text = taskEls().status.textContent;
  assert(text.includes('112') && text.includes('109') && text.includes('-3'),
    `real ref/measured/deviation (got: ${text})`);
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 21, 500), 'final bubble');
  popoverButton('Start using TapTempo').dispatch('click', {});
  await until(() => !driver.isActive(), 1000);
  const record = parseOnboardingState(JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1')));
  assert(record.completed === true, 'completed saved');
});

await test('(tour) navigation-by-tab, swipe and keys all complete (shared channel)', async () => {
  const { ctrl, onb, driver } = await freshTour({ fromStep: stepId('nav-metro') });
  // Entering at the nav step stages NOTHING (navigation is the task):
  assert(ctrl.state.mode === 'metronome' || ctrl.state.mode === 'tap');
  assert(taskEls().status.classList.contains('tt-done') === false, 'open until navigation');
  // Tab tap OR swipe OR ←/→ — one shared app event completes it:
  ctrl.state.mode = 'metronome';
  onb.notify({ type: 'mode' });
  assert(driver.index === stepId('nav-metro'), 'no advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ navigation complete');
  driver.destroy();
});

await test('(tour) BPM-input fix stays active: input release rule unchanged', async () => {
  // The Chrome-Android fix (js/input.js + input-focus suite) is app-level;
  // here we only prove the tour does not reintroduce focus traps: the
  // BPM step frees the page (allowPageInteraction) and never refocuses.
  const { ctrl, driver } = await freshTour({ fromStep: stepId('metro-bpm') });
  assert(driver.index === stepId('metro-bpm'));
  const stepConfig = driver.config.steps[driver.index];
  assert(stepConfig.allowPageInteraction === true, 'page stays tappable');
  driver.destroy();
});

await test('(tour) pedal tail: verify codes, config save, practice checklist', async () => {
  const { ctrl, onb, driver } = await freshTour({ chapter: 'pedals', method: 'pedals' });
  const pedStart = 0;
  assert(driver.index === pedStart, 'pedal chapter opened');

  driver.moveTo(pedStart + 1); // ped-verify
  assert(await until(() => driver.index === pedStart + 1, 500));
  assert(taskEls().status.classList.contains('tt-done') === false, 'no codes yet');
  onb.notify({ type: 'pedal-press', code: 'Numpad0' });
  assert(taskEls().status.classList.contains('tt-done') === false, 'one pedal is not each');
  onb.notify({ type: 'pedal-press', code: 'PageDown' });
  assert(driver.index === pedStart + 1, 'no advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ both pedals');
  assert(taskEls().status.textContent.includes('Numpad0') &&
    taskEls().status.textContent.includes('PageDown'),
    `shows the RAW codes (got: ${taskEls().status.textContent})`);

  driver.moveTo(pedStart + 2); // ped-config (Settings save event)
  assert(await until(() => driver.index === pedStart + 2, 500));
  onb.notify({ type: 'keys' });
  assert(taskEls().status.classList.contains('tt-done'), '✓ keys configured');

  driver.moveTo(pedStart + 4); // ped-practice checklist
  assert(await until(() => driver.index === pedStart + 4, 500));
  assert(checkRows().length === 5, 'checklist rendered');
  assert(checkRows().filter((r) => r.classList.contains('tt-done')).length === 0,
    'nothing checked yet');
  ctrl.state.metroPlaying = true;
  onb.notify({ type: 'metro-start' });
  assert(checkRows().filter((r) => r.classList.contains('tt-done')).length === 1, 'row 1');
  ctrl.state.metroPlaying = false;
  onb.notify({ type: 'metro-stop' });
  assert(checkRows().filter((r) => r.classList.contains('tt-done')).length === 1, 'screen Stop is not a pedal press');
  onb.notify({ type: 'metro-stop', action: 'tapStop' });
  ctrl.state.metroBpm = 104;
  onb.notify({ type: 'metro-tap' });
  assert(checkRows().filter((r) => r.classList.contains('tt-done')).length === 3, 'rows 2+3');
  ctrl.state.metroPlaying = true;
  onb.notify({ type: 'metro-start', action: 'contextAction' });
  assert(checkRows().filter((r) => r.classList.contains('tt-done')).length === 4, 'row 4');
  ctrl.state.mode = 'tap';
  ctrl.state.metroPlaying = false;
  ctrl.state.series = [{ n: 1, bpm: 104, deviation: null }];
  onb.notify({ type: 'mode', handoffBpm: 104 });
  assert(driver.index === pedStart + 4, 'no automatic advance');
  assert(checkRows().filter((r) => r.classList.contains('tt-done')).length === 5, 'row 5: all done');
  assert(taskEls().status.classList.contains('tt-done'), 'overall ✓ on the practice step');
  driver.destroy();
  await until(() => !driver.isActive(), 1000);
});

await test('(tour) cleanup: quit mid-tour restores data and stops mic + metronome', async () => {
  const original = [{ n: 1, bpm: 124, deviation: null }];
  const { ctrl, onb, driver } = await freshTour({ initial: { series: [...original] } });
  ctrl.state.series = [];
  onb.notify({ type: 'reset' });
  ctrl.state.series = [{ n: 1, bpm: 126, deviation: null }];
  ctrl.state.pedal = 'auto';
  ctrl.state.autoRunning = true;
  ctrl.state.metroPlaying = true;
  ctrl.journal.length = 0;
  driver.destroy();
  assert(!driver.isActive(), 'driver torn down');
  assert(ctrl.journal.some(([k]) => k === 'stopAuto'), 'mic released');
  assert(ctrl.journal.some(([k]) => k === 'stopMetro'), 'metronome stopped');
  assert(ctrl.state.pedal === 'tap', 'pedal role back');
  const restore = ctrl.journal.find(([k]) => k === 'restore');
  const snapshot = JSON.parse(restore[1]);
  assert(JSON.stringify(snapshot.seriesRows) === JSON.stringify(original) && snapshot.metroBpm === 120,
    'practice reset and later taps did not affect the original session');
  const record = parseOnboardingState(JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1') ?? '{}'));
  assert(record.completed !== true, 'a quit never marks completion');
});

await test('(tour) finishing keeps practice measurements only when the user confirms', async () => {
  const { ctrl, driver } = await freshTour({ fromStep: finalIndexFor('touchscreen') });
  ctrl.state.series = [{ n: 1, bpm: 108, deviation: null }];
  const keep = lastPopover().children.find((el) => el.dataset.ttInjected === 'keep');
  const checkbox = keep.children[0];
  checkbox.checked = true;
  checkbox.dispatch('change');
  popoverButton('Start using TapTempo').dispatch('click');
  assert(!driver.isActive());
  assert(ctrl.state.series[0]?.bpm === 108, 'the practice series was kept');
  assert(!ctrl.journal.some(([entry]) => entry === 'restore'), 'the snapshot was not restored');
});

await test('(tour) Help overrides: pedal setup and keyboard forks for touch users', async () => {
  storeMap.set(
    'tap-tempo-v2:onboarding:v1',
    JSON.stringify({ completed: false, optedOut: false, controlMethod: 'touchscreen' }),
  );
  ctrlGlobalReset();
  for (const [id, length, title] of [
    ['help-pedals', 6, 'Bluetooth pedals — connect'],
    ['help-keys', 3, 'Keyboard shortcuts'],
  ]) {
    const previous = globalThis.__fakeDriver;
    registry.get(id).dispatch('click');
    assert(await until(() => globalThis.__fakeDriver !== previous && globalThis.__fakeDriver?.isActive()),
      `${id} creates a new tour`);
    const driver = globalThis.__fakeDriver;
    assert(driver.config.steps.length === length && driver.config.steps[0].popover.title === title,
      'only the requested chapter and finish are included');
    driver.destroy();
  }
  const stored = parseOnboardingState(JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1')));
  assert(stored.controlMethod === 'touchscreen', 'overrides never rewrite the preference');
});

await test('(tour) Help method switcher persists a new preference', () => {
  onboarding.refreshHelpSection();
  registry.get('help-method-keyboard').dispatch('click', {});
  const record = parseOnboardingState(JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1')));
  assert(record.controlMethod === 'keyboard', 'switched');
  assert(helpCheckbox.checked === true, 'auto-show unaffected by the method switch');
  registry.get('help-method-touchscreen').dispatch('click', {});
  assert(parseOnboardingState(JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1'))).controlMethod === 'touchscreen');
});

await test('(tour) welcome "Not now" persists nothing; "Don’t show" persists opt-out', () => {
  storeMap.delete('tap-tempo-v2:onboarding:v1');
  onboarding.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === true, 'welcome shown again');
  registry.get('welcome-later').dispatch('click', {});
  assert(welcomeDialog.open === false);
  assert(storeMap.get('tap-tempo-v2:onboarding:v1') == null, 'nothing saved');
  onboarding.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === true);
  registry.get('welcome-never').dispatch('click', {});
  const record = parseOnboardingState(JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1')));
  assert(record.optedOut === true);
  onboarding.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === false, 'never auto-shows again');
});

await test('(tour) every main step has working Next/Back (regression walk)', async () => {
  const { onb, driver } = await freshTour({ fromStep: 0 });
  const last = finalIndexFor('touchscreen');
  for (let i = 0; i < last; i++) {
    const next = navBtn('next');
    assert(next !== null, `step ${i}: Next rendered`);
    if (i > 0) assert(navBtn('prev') !== null, `step ${i}: Back rendered`);
    next.dispatch('click', {});
    assert(await until(() => driver.index === i + 1, 600), `Next advanced ${i} → ${i + 1}`);
  }
  assert(navBtn('next') === null, 'final: no Next');
  assert(navBtn('prev') !== null, 'final: Back exists');
  popoverButton('Start using TapTempo').dispatch('click', {});
  await until(() => !driver.isActive(), 1000);
  assert(!driver.isActive(), 'finished from its own buttons');
  onb.maybeShowWelcomeAtStartup();
  assert(welcomeDialog.open === false, 'no welcome after completion');
});

await test('(tour) stray events never move or complete anything after a quit', async () => {
  const { onb, driver } = await freshTour({ fromStep: 0 });
  assert(documentListeners.get('click')?.size === 1, 'one temporary popover handler');
  driver.destroy();
  assert(documentListeners.get('click')?.size === 0, 'temporary handler removed');
  assert(registry.get('help-pedals').listeners.click.length === 1, 'Help handler wired only once');
  const indexAfter = globalThis.__fakeDriver.index;
  onb.notify({ type: 'pedal-press', code: 'KeyQ' });
  onb.notify({ type: 'tap' });
  await sleep(120);
  assert(globalThis.__fakeDriver.index === indexAfter, 'nothing moves after quit');
  assert(onb.isActive() === false);
});

/** Reset the shared module-level controller state used by the Help
    scenarios (those run on the shared instance on purpose). */
function ctrlGlobalReset() {
  CTRL.state.series = [];
  CTRL.state.metroPlaying = false;
  CTRL.state.autoRunning = false;
  CTRL.state.mode = 'tap';
  CTRL.journal.length = 0;
}

report('onboarding tour');
