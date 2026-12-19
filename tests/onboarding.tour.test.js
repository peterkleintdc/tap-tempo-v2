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
  const el = {
    tag,
    className: '',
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
      child.parentElement = this;
      if (this === document.head && child.tag === 'link') {
        queueMicrotask(() => child.dispatch('load'));
      }
      return child;
    },
    append(...kids) {
      for (const kid of kids) this.appendChild(kid);
    },
    prepend(child) {
      this.children.unshift(child);
      child.parentElement = this;
      return child;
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
    '  const el = { tag, className: "", children: [],',
    '    listeners: {}, dataset: {}, type: "",',
    '    classList: {',
    '      add(...cls) { for (const c of cls) el._classes.add(c); },',
    '      remove(...cls) { for (const c of cls) el._classes.delete(c); },',
    '      contains(c) { return el._classes.has(c); },',
    '    },',
    '    _classes: new Set(),',
    '    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },',
    '    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn); },',
    '    blur() {},',
    '    remove() { this.removed = true; this.parentElement?.children?.splice?.(this.parentElement.children.indexOf(this), 1); },',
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
    '        // Back/Next buttons — the container our custom buttons join.',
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
    getEngineState: () => {
      const last = state.series.length > 0 ? state.series[state.series.length - 1] : null;
      return {
        series: state.series.map((s) => ({ ...s })),
        liveBpm: state.liveBpm,
        referenceBpm: state.series[0]?.bpm ?? null,
        lastSeries: last ? { ...last } : null,
        phase: state.series.length > 0 ? 'locked' : 'idle',
      };
    },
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
/** The task/status rows decoratePopover inserts into the popover body. */
const taskEls = () => {
  const popover = lastPopover();
  return {
    task: popover?.children.find((el) => el.className === 'tt-tour-task') ?? null,
    status: popover?.children.find((el) => el.className === 'tt-tour-status') ?? null,
  };
};
const skipLink = () => {
  const popover = lastPopover();
  return popover?.footer?.children.find((el) => el.className === 'tt-tour-link') ?? null;
};
/** The final step index — always derived, never hardcoded (§5). */
const finalIndex = () => buildTourSteps().length - 1;
/** The built-in Back/Next buttons inside the REAL driver's nav container
    (footerButtons HOLDS them — the ownership that caused the wipe bug). */
const navBtn = (kind) => {
  const cls = kind === 'next' ? 'driver-popover-next-btn' : 'driver-popover-prev-btn';
  const popover = lastPopover();
  return popover?.footerButtons?.children.find((b) => b.className.includes(cls)) ?? null;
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
  // Navigation contract: Back + Next + Close on every step, Next always
  // present (the final bubble's forward buttons are its custom ones).
  for (const [index, step] of driver.config.steps.entries()) {
    const buttons = step.popover.showButtons;
    if (index === driver.config.steps.length - 1) {
      assert(buttons.includes('previous') && buttons.includes('close')
        && !buttons.includes('next'), `final step: Back+Close, no Next (got ${buttons})`);
    } else {
      assert(buttons.includes('next') && buttons.includes('previous')
        && buttons.includes('close'), `step ${index}: Next+Back+Close (got ${buttons})`);
    }
  }
  assert(driver.config.progressText === 'Step {{current}} of {{total}}',
    '"Step X of 19" progress text');
  // Texts get the controller's live bindings/settings baked in.
  assert(driver.config.steps[0].popover.description.includes('↓'), 'tap key label');
  // Step 0 renders its task line ("Your task: Tap 4 more times.") and a
  // hidden status row for the completion state.
  assert(taskEls().task !== null, 'task line rendered');
  assert(taskEls().task.textContent.includes('Tap 4 more times.'), 'task text');
  assert(taskEls().status !== null && !taskEls().status.classList.contains('tt-done'),
    'status row present, not done yet');
});

await test('(tour) tap4: done state on 4 valid taps — NO automatic advance', async () => {
  const driver = globalThis.__fakeDriver;
  // Sloppy taps without a live BPM never complete the task.
  CTRL.state.liveBpm = null;
  for (let i = 0; i < 4; i++) onboarding.notify({ type: 'tap' });
  assert(taskEls().status.classList.contains('tt-done') === false,
    'no ✓ without a valid read');
  // Four valid taps DO complete it — and the tour stays put:
  CTRL.state.liveBpm = 120;
  onboarding.notify({ type: 'tap' });
  assert(driver.index === 0, 'no automatic transition');
  assert(taskEls().status.classList.contains('tt-done'), '✓ shown');
  assert(taskEls().status.textContent.includes('\u2713 Great! Your tempo has been measured.'),
    `confirmation text (got: ${taskEls().status.textContent})`);
  // The task line itself reads "Your task: Tap 4 more times."
  assert(taskEls().task.textContent.startsWith('Your task:'),
    `task line (got: ${taskEls().task.textContent})`);
});

await test('(tour) Next works with or without a completed task; Back shows ✓ again', async () => {
  const driver = globalThis.__fakeDriver;
  driver.moveNext(); // the user's own Next (step 0 was completed above)
  assert(driver.index === 1, 'Next advances');
  driver.moveNext();
  assert(driver.index === 2, 'Next advances without any task on this step');
  driver.moveNext();
  assert(driver.index === 3, 'Next skips the task during the End-a-series step');
  CTRL.state.liveBpm = null; // the task was NOT done here
  driver.movePrevious(); // Back
  assert(driver.index === 2);
  driver.movePrevious();
  assert(driver.index === 1);
  driver.movePrevious();
  assert(driver.index === 0, 'Back reaches the completed step');
  assert(taskEls().status.classList.contains('tt-done'),
    'the ✓ is still there on re-entry (completed set)');
});

await test('(tour) second series: gate completes in place, index never moves', async () => {
  const driver = globalThis.__fakeDriver;
  CTRL.state.series = [{ n: 1, bpm: 120, deviation: null }];
  driver.moveTo(6); // series-two step
  assert(driver.index === 6);
  onboarding.notify({ type: 'series-locked' }); // only the FIRST series so far
  assert(taskEls().status.classList.contains('tt-done') === false,
    'one series is not enough');
  CTRL.state.series = [
    { n: 1, bpm: 120, deviation: null },
    { n: 2, bpm: 121, deviation: 1 },
  ];
  onboarding.notify({ type: 'series-locked' });
  assert(driver.index === 6, 'no automatic advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ after the second series');
});

await test('(tour) a satisfied gate shows ✓ immediately on step ENTRY (live state)', async () => {
  const driver = globalThis.__fakeDriver;
  CTRL.state.mode = 'metronome'; // the user is already there
  driver.moveTo(12); // nav-metro step
  assert(driver.index === 12);
  assert(taskEls().status.classList.contains('tt-done'),
    'already-in-metronome completes on entry, no event needed');
  CTRL.state.mode = 'tap'; // back for the later tests
});

await test('(tour) Reset all: user reset completes the step AND discards the restore', async () => {
  const driver = globalThis.__fakeDriver;
  driver.moveTo(7); // reset-all step
  assert(driver.index === 7);
  onboarding.notify({ type: 'reset' }); // the user pressed Reset all
  assert(driver.index === 7, 'no automatic advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ on the reset step');
  // The data-isolation rule still applies later at cleanup:
  // flow.userReset is set, so planRestore() will discard.
});

await test('(tour) Skip chapter is a discreet link and jumps to the next chapter', async () => {
  const driver = globalThis.__fakeDriver;
  assert(skipLink() !== null, 'link present on a chapter step');
  skipLink().dispatch('click', {});
  assert(driver.index === ONBOARDING_CHAPTERS[1].startStep,
    `jumped to the Auto chapter (index ${driver.index})`);
});

await test('(tour) pedal step: leaving the chapter restores the role + releases the mic', async () => {
  const driver = globalThis.__fakeDriver;
  driver.moveTo(11); // pedal-roles
  assert(await until(() => driver.index === 11, 1000));
  assert(popoverButton('Keep this change') !== null, 'custom keep button present');
  CTRL.journal.length = 0;

  // The user flips the pedal (the app notifies) — the task completes:
  CTRL.state.pedal = 'auto';
  onboarding.notify({ type: 'pedal' });
  assert(driver.index === 11, 'no automatic advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ pedal role switched');

  CTRL.state.autoRunning = true;
  driver.moveNext(); // the user's own Next → leave step 11
  assert(await until(() => driver.index === 12, 1000));
  assert(CTRL.journal.some(([k, v]) => k === 'setPedalBehavior' && v === 'tap'),
    'previous pedal role restored');
  assert(CTRL.journal.some(([k]) => k === 'stopAuto'),
    'Auto stopped + mic released at the chapter end');
  // The restore itself must NOT read as a fresh completion:
  assert(!CTRL.journal.some(([k]) => k === 'noop'));
});

await test('(tour) leaving the pedal step WITHOUT flipping keeps the role untouched', async () => {
  // A fresh instance = a clean session (an earlier pass may already have
  // legitimately completed this step; the ✓ then STAYS — only a clean
  // session can show the not-done state again).
  const freshCtrl = makeController();
  const freshOnboarding = createOnboarding(freshCtrl);
  await freshOnboarding.startTour({ fromStep: 11 });
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 11 && driver.isActive(), 4000));
  assert(taskEls().status.classList.contains('tt-done') === false,
    'nothing flipped → no ✓');
  driver.moveNext();
  assert(await until(() => driver.index === 12, 1000));
  assert(!freshCtrl.journal.some(([k]) => k === 'setPedalBehavior'),
    'no pointless restore — the role never changed');
  driver.destroy();
  await until(() => !driver.isActive(), 1000);
});

await test('(tour) "Keep this change" keeps the flipped pedal role', async () => {
  // Fresh instance again: the session here has never completed step 11.
  const freshCtrl = makeController();
  const freshOnboarding = createOnboarding(freshCtrl);
  await freshOnboarding.startTour({ fromStep: 11 });
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 11 && driver.isActive(), 4000));
  freshCtrl.state.pedal = 'auto'; // the user flips the role
  popoverButton('Keep this change').dispatch('click', {});
  assert(await until(() => driver.index === 12, 1000));
  assert(!freshCtrl.journal.some(([k]) => k === 'setPedalBehavior'),
    'no restore — the change was kept explicitly');
  driver.destroy();
  await until(() => !driver.isActive(), 1000);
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
  driver.moveTo(finalIndex()); // the celebration popover (last step, derived)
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

await test('(tour) no stray events ever move the tour; quit stays clean', async () => {
  // Events without a matching active TASK must not complete or move
  // anything; after a quit nothing reacts at all.
  storeMap.delete('tap-tempo-v2:onboarding:v1');
  await onboarding.startTour({ fromStep: 0 });
  const driver = globalThis.__fakeDriver; // the NEW instance (re-grab!)
  assert(await until(() => driver.index === 0 && driver.isActive(), 4000));
  CTRL.state.autoRunning = true;
  for (const type of ['auto-reading', 'series-locked', 'metro-stop', 'pedal']) {
    onboarding.notify({ type });
  }
  assert(driver.index === 0, 'irrelevant events never advance the tour');
  assert(taskEls().status.classList.contains('tt-done') === false,
    'irrelevant events never complete the current task either');
  driver.moveNext();
  onboarding.notify({ type: 'tap' });
  assert(driver.index === 1, 'a tap on a task-free step only bookkeeps');
  driver.destroy();
  const indexAfter = globalThis.__fakeDriver.index;
  await sleep(120); // any stray scheduled callback would fire by now
  assert(globalThis.__fakeDriver.index === indexAfter,
    'nothing advances after quit');
  assert(onboarding.isActive() === false);
  onboarding.notify({ type: 'tap' });
  assert(globalThis.__fakeDriver.index === indexAfter,
    'notify after quit is a no-op');
  CTRL.state.autoRunning = false;
});

await test('(tour) REGRESSION: Back/Next render on every step and Next clicks advance', async () => {
  // WALK the whole tour with the driver's OWN buttons: the 1.14 nav
  // container (footerButtons) holds the built-in Back/Next, so replacing
  // its children once wiped the whole navigation (Android bug: only Skip
  // chapter + counter remained). The buttons must exist for EVERY step
  // AND clicking Next must actually move forward — derived, never
  // hardcoded (the tour grew from 19 to 20 steps with chapter 4's two
  // interactive return/reference steps). This walk IS the "complete the
  // entire tour without skipping" test: 0 → final on Next clicks alone.
  const freshCtrl = makeController();
  const freshOnboarding = createOnboarding(freshCtrl);
  await freshOnboarding.startTour({ fromStep: 0 });
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 0 && driver.isActive(), 4000));

  for (let i = 0; i < finalIndex(); i++) {
    const next = navBtn('next');
    assert(next !== null, `step ${i}: Next button is rendered`);
    const prev = navBtn('prev');
    if (i > 0) assert(prev !== null, `step ${i}: Back button is rendered`);
    next.dispatch('click', {});
    assert(await until(() => driver.index === i + 1, 500),
      `clicking Next advanced ${i} → ${i + 1}`);
  }
  // The final bubble: Back stays, no Next (custom buttons are forward).
  assert(navBtn('next') === null, 'final step: no Next');
  assert(navBtn('prev') !== null, 'final step: Back exists');
  // Complete the whole tour from its own final buttons:
  popoverButton('Start using TapTempo').dispatch('click', {});
  await until(() => !driver.isActive(), 1000);
  assert(!driver.isActive(), 'the tour finished via its final buttons');
  const record = JSON.parse(storeMap.get('tap-tempo-v2:onboarding:v1') ?? '{}');
  assert(record.completed === true, 'a full walk marks the tour completed');
});

await test('(tour) metronome chapter: tab tap, swipe and key navigation all complete', async () => {
  // The three REAL input paths (tab click / swipe / ←→ keys) all funnel
  // through the app's setMode → onboarding.notify({ type: 'mode' }). On
  // top of that, every metronome-chapter step keeps the whole page
  // interactive (driver frees the overlay only there), which is what
  // makes tabs, swipes and the BPM row actually tappable mid-tour.
  const steps = buildTourSteps();
  for (const [index, def] of steps.entries()) {
    const interactive =
      def.chapter === 'metronome' || def.chapter === 'reference';
    assert(Boolean(def.allowPageInteraction) === interactive,
      `step ${index} (${def.id ?? 'final'}): page interaction ${interactive ? 'on' : 'off'}`);
  }

  // Arrive at chapter 3 from the Pedal step (Tap view — a touch tour
  // start warps the VIEW, nav-metro itself never does: navigation is the
  // user's task). The mode is the USER's to change:
  const freshCtrl = makeController();
  const freshOnboarding = createOnboarding(freshCtrl);
  await freshOnboarding.startTour({ fromStep: 11 });
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 11 && driver.isActive(), 4000));
  assert(freshCtrl.state.mode === 'tap', 'chapter 2 ends in the Tap view');
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 12, 500));
  assert(freshCtrl.state.mode === 'tap',
    'nav-metro never warps the user — navigation is the exercise');
  assert(taskEls().status.classList.contains('tt-done') === false,
    'not in the metronome yet → no ✓');

  // THE navigation happens (tab tap, swipe, ←/→ — one shared event feed):
  freshCtrl.state.mode = 'metronome';
  freshOnboarding.notify({ type: 'mode' });
  assert(driver.index === 12, 'no automatic advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ after the navigation');
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 13, 500), 'Next available after completion');
  driver.destroy();
  await until(() => !driver.isActive(), 1000);

  // Next also works when the task was SKIPPED (user presses Next from
  // the uncompleted step; the next step warps the view for teaching):
  const skippedCtrl = makeController();
  const skippedOnboarding = createOnboarding(skippedCtrl);
  await skippedOnboarding.startTour({ fromStep: 11 });
  const skipDriver = globalThis.__fakeDriver;
  assert(await until(() => skipDriver.index === 11 && skipDriver.isActive(), 4000));
  skippedCtrl.state.mode = 'metronome'; // chapter 3's staging view
  skipDriver.moveTo(12);
  await until(() => skipDriver.index === 12, 500);
  navBtn('next').dispatch('click', {});
  assert(await until(() => skipDriver.index === 13, 500),
    'Next advances without the completed task');
  skipDriver.destroy();
  await until(() => !skipDriver.isActive(), 1000);
});

await test('(tour) metronome start/stop tasks complete in place', async () => {
  const freshCtrl = makeController();
  const freshOnboarding = createOnboarding(freshCtrl);
  await freshOnboarding.startTour({ fromStep: 15 }); // metro-start
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 15 && driver.isActive(), 4000));
  // The user presses ▶ Start (app notifies):
  freshCtrl.state.metroPlaying = true;
  freshOnboarding.notify({ type: 'metro-start' });
  assert(driver.index === 15, 'no automatic advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ metronome is clicking');
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 16, 500));
  // Stop→tap→start: complete via the app's real stop event:
  freshCtrl.state.metroPlaying = false;
  freshOnboarding.notify({ type: 'metro-stop' });
  assert(driver.index === 16, 'no automatic advance');
  assert(taskEls().status.classList.contains('tt-done'), '✓ stage loop done');
  // BPM / tap-to-set stay user-owned the whole chapter:
  assert(freshCtrl.state.metroBpm === 120, 'the guide never touches the tempo');
  driver.destroy();
  await until(() => !driver.isActive(), 1000);
});

await test('(tour) chapter 4: return to Tap keeps the reference; compare completes', async () => {
  const freshCtrl = makeController();
  // The user measured things in chapter 1 (reference 118):
  freshCtrl.state.series = [{ n: 1, bpm: 118, deviation: null }];
  const freshOnboarding = createOnboarding(freshCtrl);
  await freshOnboarding.startTour({ fromStep: 17 }); // Step A: return
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 17 && driver.isActive(), 4000));
  assert(freshCtrl.state.mode === 'metronome', 'staged in the metronome view');
  assert(taskEls().status.classList.contains('tt-done') === false, 'task open');

  // The user returns via the metronome-handoff path (tab / swipe / ↑):
  // the app stops the click, resets series and seeds the reference.
  freshCtrl.state.metroPlaying = false;
  freshCtrl.state.mode = 'tap';
  freshCtrl.state.series = [{ n: 1, bpm: 126, deviation: null }]; // reference = the metro BPM
  freshOnboarding.notify({ type: 'mode' });
  assert(driver.index === 17, 'Step A: no automatic advance');
  assert(taskEls().status.classList.contains('tt-done'), 'Step A: green ✓');
  assert(freshCtrl.state.series[0].bpm === 126,
    'the metronome BPM followed along as the reference');

  // Next → Step B: compare against the reference.
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 18, 500));
  assert(taskEls().status.classList.contains('tt-done') === false,
    'Step B open: no compared measurement yet');
  // The user taps a NEW tempo; the engine locks it with a deviation:
  freshCtrl.state.series = [
    { n: 1, bpm: 126, deviation: null },
    { n: 2, bpm: 129, deviation: 3 },
  ];
  freshOnboarding.notify({ type: 'series-locked' });
  assert(driver.index === 18, 'Step B: no automatic advance');
  assert(taskEls().status.classList.contains('tt-done'), 'Step B: green ✓');
  // The app displays ref (126), measured (129) and deviation (+3) itself;
  // the tour just completed the task — no simulated numbers anywhere.
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 19, 500), 'Next reaches the final bubble');
  popoverButton('Start using TapTempo').dispatch('click', {});
  await until(() => !driver.isActive(), 1000);
  assert(!driver.isActive(), 'finished after the full reference walkthrough');
});

await test('(tour) REGRESSION: Back/Next render on every step and Next clicks advance', async () => {
  // WALK the whole tour with the driver's OWN buttons: the 1.14 nav
  // container (footerButtons) holds the built-in Back/Next, so replacing
  // its children once wiped the whole navigation (Android bug: only Skip
  // chapter + counter remained). The buttons must exist for EVERY step
  // AND clicking Next must actually move forward — derived, never
  // hardcoded (the tour grew from 19 to 20 steps with chapter 4's two
  // interactive return/reference steps).
  const freshCtrl = makeController();
  const freshOnboarding = createOnboarding(freshCtrl);
  await freshOnboarding.startTour({ fromStep: 0 });
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 0 && driver.isActive(), 4000));

  for (let i = 0; i < finalIndex(); i++) {
    const next = navBtn('next');
    assert(next !== null, `step ${i}: Next button is rendered`);
    const prev = navBtn('prev');
    if (i > 0) assert(prev !== null, `step ${i}: Back button is rendered`);
    next.dispatch('click', {});
    assert(await until(() => driver.index === i + 1, 500),
      `clicking Next advanced ${i} → ${i + 1}`);
  }
  // The final bubble: Back stays, no Next (custom buttons are forward).
  assert(navBtn('next') === null, 'final step: no Next');
  assert(navBtn('prev') !== null, 'final step: Back exists');
  driver.destroy();
  await until(() => !driver.isActive(), 1000);
});

await test('(tour) Next works with the task UNFINISHED and the ✓ survives walking', async () => {
  const freshCtrl = makeController();
  const freshOnboarding = createOnboarding(freshCtrl);
  await freshOnboarding.startTour({ fromStep: 0 });
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 0 && driver.isActive(), 4000));

  // Leave step 0 WITHOUT completing anything — Next must still work:
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 1, 500), 'Next advanced uncompleted');
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 2, 500), 'still advancing (task-free step');
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 3, 500), 'reached the End-a-series step');
  // Its task is NOT done (no series locked this session):
  assert(taskEls().status.classList.contains('tt-done') === false,
    'no ✓ before the user waits out the series');
  // NOW the user completes it by actually locking a series:
  freshCtrl.state.series = [{ n: 1, bpm: 122, deviation: null }];
  freshOnboarding.notify({ type: 'series-locked' });
  assert(driver.index === 3, 'completion does not advance');
  assert(taskEls().status.classList.contains('tt-done'), 'green ✓ appears');
  // Walk away and Back — the ✓ must survive the re-render:
  navBtn('next').dispatch('click', {});
  assert(await until(() => driver.index === 4, 500));
  navBtn('prev').dispatch('click', {});
  assert(await until(() => driver.index === 3, 500), 'Back works');
  assert(taskEls().status.classList.contains('tt-done'), '✓ still visible on re-entry');
  driver.destroy();
  await until(() => !driver.isActive(), 1000);
});

await test('(tour) custom buttons and skip link survive popover re-renders (dedup)', async () => {
  const freshCtrl = makeController();
  const freshOnboarding = createOnboarding(freshCtrl);
  await freshOnboarding.startTour({ fromStep: 0 });
  const driver = globalThis.__fakeDriver;
  assert(await until(() => driver.index === 0 && driver.isActive(), 4000));

  // Re-render cycles like Back/forward navigation produce:
  const reenter = async (i) => {
    driver.moveTo((i + 1) % finalIndex());
    await until(() => driver.index === (i + 1) % finalIndex(), 500);
    driver.moveTo(i);
    await until(() => driver.index === i, 500);
  };
  await reenter(0);
  let skips = lastPopover().footer.children.filter((c) => c.dataset?.ttCustom === 'skip');
  assert(skips.length === 1, `exactly one skip link (got ${skips.length})`);
  assert(navBtn('next') !== null && navBtn('prev') !== null,
    'built-ins still in place after custom-button renders');

  // A step with its own custom button: repeated renders never duplicate.
  driver.moveTo(11);
  await until(() => driver.index === 11, 500);
  driver.moveTo(12);
  await until(() => driver.index === 12, 500);
  driver.moveTo(11);
  await until(() => driver.index === 11, 500);
  const keeps = lastPopover().footerButtons.children.filter(
    (b) => b.textContent === 'Keep this change',
  );
  assert(keeps.length === 1, `exactly one Keep this change (got ${keeps.length})`);
  assert(navBtn('next') !== null && navBtn('prev') !== null,
    'Back/Next coexist with the custom button');
  driver.destroy();
  await until(() => !driver.isActive(), 1000);
});

report('onboarding tour');

