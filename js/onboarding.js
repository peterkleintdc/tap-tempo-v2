/**
 * onboarding.js — the interactive introduction ("guided tour"), v2.
 *
 * The ONLY module that knows Driver.js (pinned to 1.14.0 from jsDelivr —
 * the exact lazy-import pattern js/autoBpm.js uses for its analysis
 * library, so a CDN outage becomes an explainable error and the app
 * itself never pays for the library until the tour runs). Everything
 * else routes through a narrow controller handed in by main.js:
 *
 *   const onboarding = createOnboarding(controller);
 *   onboarding.initOnboarding();       // welcome + Settings→Help wiring
 *   onboarding.notify({ type: 'tap' }); // main.js feeds existing events
 *   onboarding.isActive();
 *
 * Design principles (v2):
 * - Teaches a real workflow: 21 main steps in four chapters (Tap &
 *   compare 9, Auto 4, Metronome 6, Return-with-reference 2), plus an
 *   OPTIONAL tail chosen by the user's control method: a Bluetooth
 *   pedal setup chapter (5 steps) or a keyboard shortcuts chapter
 *   (2 steps), each also startable from Settings → Help.
 * - ONE concept per step, ONE action per interactive step; short
 *   texts; Back/Next/Close on every step; Next is always available even
 *   with the task unfinished; a green ✓ completes a task IN PLACE and
 *   the user presses Next THEMSELVES (no automatic transitions, no
 *   tour-owned timers at all).
 * - STATE-AWARE: gates are live-state predicates re-evaluated on entry
 *   AND on app events, so a task already satisfied (first series
 *   already locked, second series existing, Auto already listening,
 *   metronome already playing, correct view already open) shows its ✓
 *   immediately. Descriptions and confirmations may be functions
 *   (describe/done) that read LIVE application state — the tour never
 *   invents example values.
 * - CONTROL METHOD: the welcome dialog asks Touchscreen / Keyboard /
 *   Bluetooth pedals (stored in onboarding prefs). Touchscreen texts
 *   never mention pedals; keyboard texts use the user's ACTUAL bound
 *   keys (read live from the mapping); pedal users get the optional
 *   pairing/setup chapter. The choice never changes app capabilities.
 * - The tour's measurements are ISOLATED from user data: before the
 *   tour the series list / auto graph points / metronome BPM / pedal
 *   role are snapshotted and restored unless the user chooses to keep
 *   practice changes. Reset all is part of the exercise.
 *   Changes the user explicitly SAVES in Settings (keys, thresholds)
 *   are their own data and are kept.
 * - Cleanup on ANY exit stops Auto + releases the mic, stops a playing
 *   metronome, restores the pedal role and the snapshot and tears down
 *   every listener of its own.
 *
 * WHY disable Driver's own keyboard control unconditionally: ←/→ and
 * ↑/↓ are BOUND PEDAL / app actions. Pointer-activated tour buttons
 * release focus so subsequent pedal presses reach the app.
 */

import {
  loadOnboardingState,
  saveOnboardingState,
  shouldAutoShowOnboarding,
} from './settings.js';

/** Pinned exactly like autoBpm.js pins its library — never float. */
export const DRIVER_VERSION = '1.14.0';
export const DRIVER_ESM_URL =
  `https://cdn.jsdelivr.net/npm/driver.js@${DRIVER_VERSION}/dist/driver.js.mjs`;
export const DRIVER_CSS_URL =
  `https://cdn.jsdelivr.net/npm/driver.js@${DRIVER_VERSION}/dist/driver.min.css`;

/** Test seam ONLY: the repo is zero-build (no bundler or module-mocking
    tooling), so the headless tour suite points these at local files to
    exercise the tour state machine without a browser. The app never
    calls this. */
let driverAssetOverride = null;
export function configureDriverAssetsForTesting({ esmUrl, cssUrl }) {
  driverAssetOverride = { esm: esmUrl, css: cssUrl };
}

const POPOVER_CLASS = 'tt-popover';

/** Chapter ids + Help labels. Start indexes are DERIVED from the built
    step list (chapterIndex) because the tail chapters exist only for
    some control methods — the number of steps is never hardcoded. */
export const ONBOARDING_CHAPTERS = [
  { id: 'tap', label: 'Learn: Tap' },
  { id: 'auto', label: 'Learn: Auto' },
  { id: 'metronome', label: 'Learn: the metronome' },
  { id: 'reference', label: 'Learn: the reference BPM' },
  { id: 'pedals', label: 'Bluetooth pedal setup' },
  { id: 'keys', label: 'Keyboard shortcuts' },
];

/** First step index of a chapter in a BUILT step list, or null. */
export function chapterIndex(steps, chapterId) {
  const index = steps.findIndex((s) => s.chapter === chapterId);
  return index === -1 ? null : index;
}

/**
 * Restore the original session unless the user explicitly opted to keep
 * the practice session.
 */
export function planRestore(snapshot, keepPractice) {
  if (!snapshot) return 'discard';
  return keepPractice ? 'discard' : 'restore';
}

/**
 * The whole tour script — pure and testable. Texts are SHORT (title /
 * two sentences / task / completion). `describe` and `done` MAY be
 * functions of `{ flow, controller }` for state-aware wording: they run
 * at popover render / completion and read LIVE app state, never invented
 * example values.
 *
 * @param {{
 *   tapKey?: string, contextKey?: string,
 *   prevKey?: string, nextKey?: string, autoKey?: string, resetKey?: string,
 *   controlMethod?: 'touchscreen'|'keyboard'|'pedals',
 *   greenBpm?: number, yellowBpm?: number, timeoutSeconds?: number,
 * }} [opt]
 */
export function buildTourSteps({
  tapKey = '↓',
  contextKey = '↑',
  prevKey = '←',
  nextKey = '→',
  autoKey = 'A',
  resetKey = 'R',
  controlMethod = 'touchscreen',
  greenBpm = 2,
  yellowBpm = 5,
  timeoutSeconds = 3,
} = {}) {
  const commands = [];
  const keyboard = controlMethod === 'keyboard';
  const keyName = (io, action) => io.controller.keyLabel(action) ?? 'Unbound';
  const viewHint = (io) => {
    if (!keyboard) return '';
    const keys = [io.controller.keyLabel('prevView'), io.controller.keyLabel('nextView')].filter(Boolean).join(' / ');
    return keys ? ` Your view keys: ${keys}.` : '';
  };
  /* Tail chapters: chosen by control method — pedals get the pairing +
     practice chapter, keyboard users a shortcuts chapter. Touchscreen
     users get none (never assume someone owns a pedal). */
  if (controlMethod === 'pedals') {
    commands.push(
      {
        id: 'ped-connect',
        chapter: 'pedals',
        element: undefined,
        side: undefined,
        title: 'Bluetooth pedals — connect',
        description:
          'Pair your pedals in Android or iOS Bluetooth settings. Then switch back to TapTempo in your browser.',
        task: 'Pair your pedals in the device\u2019s Bluetooth settings, then press Next.',
      },
      {
        id: 'ped-verify',
        chapter: 'pedals',
        element: '.mode-tabs',
        side: 'bottom',
        title: 'Bluetooth pedals — verify input',
        describe: ({ flow }) => flow.pedalCodes.size
          ? `Key codes received: ${[...flow.pedalCodes].join(', ')}.`
          : 'No key received yet. Compatible pedals act like a keyboard; check the pedal mode if nothing appears.',
        task: 'Press each pedal once and watch which key TapTempo receives.',
        done: (io) =>
          `Keys seen: ${[...io.flow.pedalCodes].join(' and ')}.`,
        gate: 'pedalCodes',
        allowPageInteraction: true,
      },
      {
        id: 'ped-config',
        chapter: 'pedals',
        element: '#settings-button',
        side: 'bottom',
        title: 'Bluetooth pedals — assign keys',
        description:
          'Settings → Keyboard & Pedals lists every action. Change captures ' +
          'your next pedal press; Save applies. What you save there is YOUR ' +
          'data and stays.',
        task: 'Open Settings → Keyboard & Pedals and assign your pedals.',
        done: 'Your keys are configured.',
        gate: 'keysSaved',
        allowPageInteraction: true,
      },
      {
        id: 'ped-workflow',
        chapter: 'pedals',
        element: undefined,
        side: undefined,
        title: 'Bluetooth pedals — the stage workflow',
        describe: (io) =>
          `Right (${keyName(io, 'tapStop')}): ${io.controller.getPedalBehavior() === 'auto' ? 'toggle Auto' : 'tap'} in Tap, set tempo when stopped, or stop and count tap one while playing. ` +
          `Left (${keyName(io, 'contextAction')}): reset in Tap, start when stopped, or stop and return with the reference.`,
      },
      {
        id: 'ped-practice',
        chapter: 'pedals',
        element: '.mode-tabs',
        side: 'bottom',
        title: 'Bluetooth pedals — practice',
        description:
          'Try the on-stage loop. Every line checks off as the state is reached.',
        task: 'Work through the list — or press Next to finish.',
        done: 'Practice complete — the stage workflow is yours.',
        checklist: [
          {
            id: 'start',
            on: 'metro-start',
            label: 'Start the metronome (▶)',
            when: (io) => io.controller.isMetronomePlaying(),
          },
          {
            id: 'stop',
            on: 'metro-stop',
            label: (io) => `Stop with the right pedal (${keyName(io, 'tapStop')})`,
            action: 'tapStop',
            when: (io) => !io.controller.isMetronomePlaying(),
          },
          {
            id: 'tap',
            on: 'metro-tap',
            label: 'Tap a new tempo on the stage',
            when: () => true,
          },
          {
            id: 'start2',
            on: 'metro-start',
            label: (io) => `Start again with the left pedal (${keyName(io, 'contextAction')})`,
            action: 'contextAction',
            when: (io) => io.controller.isMetronomePlaying(),
          },
          {
            id: 'back',
            on: 'mode',
            label: 'Return to Tap with the reference',
            when: (io) => io.flow.handoffBpm != null && io.controller.getCurrentMode() === 'tap' &&
              !io.controller.isMetronomePlaying() && io.controller.getEngineState().referenceBpm === io.flow.handoffBpm,
          },
        ],
        requireView: 'metronome',
        allowPageInteraction: true,
      },
    );
  } else if (controlMethod === 'keyboard') {
    commands.push(
      {
        id: 'keys-overview',
        chapter: 'keys',
        element: undefined,
        side: undefined,
        title: 'Keyboard shortcuts',
        description:
          `Your keys right now: ${tapKey} tap/stop, ${contextKey} context action, ` +
          `${prevKey}/${nextKey} switch views, ${autoKey} Auto on/off, ${resetKey} ` +
          `Reset all. Everything is rebindable.`,
        describe: (io) =>
          `Tap/Stop: ${keyName(io, 'tapStop')}; context: ${keyName(io, 'contextAction')}; views: ${keyName(io, 'prevView')} / ${keyName(io, 'nextView')}; ` +
          `Auto: ${keyName(io, 'toggleAuto')}; reset: ${keyName(io, 'resetAll')}; full screen: ${keyName(io, 'fullscreen')}; graph: ${keyName(io, 'graphToggle')}.`,
      },
      {
        id: 'keys-customize',
        chapter: 'keys',
        element: '#settings-button',
        side: 'bottom',
        title: 'Keyboard shortcuts — fine-tune',
        description:
          'Settings → Keyboard & Pedals lists every action: Change captures ' +
          'your next keypress, Save applies, and your own saved keys always stay.',
        task: 'Open Settings → Keyboard & Pedals to fine-tune your keys.',
        done: 'Your keys are configured.',
        gate: 'keysSaved',
        allowPageInteraction: true,
      },
    );
  }

  return [
    /* ---- Chapter 1 · Tap: measure and compare ------------------------------ */
    {
      id: 'tap-first',
      chapter: 'tap',
      element: '#tap-zone',
      side: 'bottom',
      title: 'Make your first measurement',
      describe: (io) => {
        const key = keyboard && io.controller.getPedalBehavior() === 'tap' && io.controller.keyLabel('tapStop');
        return key ? `Tap the screen or press ${key} to measure tempo.` : 'The big area measures tempo from your taps.';
      },
      task: 'Tap at least four times at a steady tempo.',
      done: (io) =>
        `First tempo measured: ${Math.round(io.controller.getEngineState().series[0]?.bpm ?? io.controller.getEngineState().liveBpm)} BPM.`,
      gate: 'tap4',
    },
    {
      id: 'bpm-display',
      chapter: 'tap',
      element: '#bpm',
      side: 'bottom',
      title: 'The BPM display',
      describe: (io) => {
        const state = io.controller.getEngineState();
        return state.phase === 'tapping'
          ? 'The big number is your live estimate — it steadies with every tap.'
          : state.lastSeries
            ? `Your saved reading is ${state.lastSeries.bpm} BPM.`
            : 'The large BPM number steadies as you tap.';
      },
    },
    {
      id: 'series-lock',
      chapter: 'tap',
      element: '#status',
      side: 'top',
      title: 'Finish the first series',
      description: 'A series ends by silence, not by a button.',
      task: `Stop tapping for ${timeoutSeconds} seconds.`,
      done: 'Your first measurement is saved as the reference.',
      gate: 'locked1',
    },
    {
      id: 'series-two-taps',
      chapter: 'tap',
      element: '#tap-zone',
      side: 'bottom',
      title: 'Make a second measurement',
      description: 'Your first series is kept — the next taps start a new one. ' +
        'Taps from the first series do not count here.',
      task: 'Now tap at least four times again.',
      done: 'Second series started.',
      gate: 'tapSecond',
    },
    {
      id: 'series-two-lock',
      chapter: 'tap',
      element: '#status',
      side: 'top',
      title: 'Finish the second measurement',
      description: 'Same as before: a pause saves the second series.',
      task: `Stop tapping for ${timeoutSeconds} seconds.`,
      done: 'Second measurement saved.',
      gate: 'locked2',
    },
    {
      chapter: 'tap',
      element: '#series-list',
      side: 'top',
      title: 'Compare the history',
      describe: (io) => {
        const rows = io.controller.getEngineState().series;
        if (!rows.length) return 'Both measurements appear in this list once you made them.';
        const parts = rows.map((s) => {
          const dev = s.deviation == null ? '' : s.deviation > 0 ? ` (+${s.deviation})` : ` (${s.deviation})`;
          return `#${s.n}: ${s.bpm} BPM${s.deviation == null ? ' (reference)' : dev}`;
        });
        return `Saved measurements: ${parts.slice(0, 2).join(', ')}.`;
      },
    },
    {
      chapter: 'tap',
      element: '#graph',
      side: 'top',
      allowPageInteraction: true, // Enlarge opens a native dialog outside the highlighted canvas.
      title: 'Compare the graph',
      description:
          'Each measurement is a point; the horizontal line is the reference. Tap ' +
        'the graph (or ⤢ Enlarge) for a bigger view — ✕ or Esc closes it.',
    },
    {
      chapter: 'tap',
      element: '#tap-zone',
      side: 'bottom',
      title: 'Understand the colors',
      describe: (io) => {
        const { green = greenBpm, yellow = yellowBpm } = io.controller.getThresholds();
        return `Green means within ±${green} BPM of the reference, yellow within ±${yellow} BPM, red beyond.`;
      },
    },
    {
      id: 'reset-all',
      chapter: 'tap',
      element: '#reset-button',
      side: 'bottom',
      title: 'Reset all',
      description: 'Reset all clears the measurements and the reference. Your original session is restored when you leave the tour.',
      task: 'Press Reset all.',
      done: 'Everything cleared.',
      gate: 'triedReset',
    },

    /* ---- Chapter 2 · Auto-BPM ---------------------------------------------- */
    {
      id: 'auto-start',
      chapter: 'auto',
      element: '#auto-toggle',
      side: 'bottom',
      title: 'Start Auto',
      describe: ({ flow }) => flow.autoPermissionDenied
        ? 'Microphone access was denied. Allow it in your browser to try again, or press Next.'
        : 'Auto listens through the microphone. It only starts when you turn it on.',
      task: 'Press 🎤 Auto to start listening.',
      done: 'Auto is listening.',
      gate: 'autoOn',
    },
    {
      chapter: 'auto',
      element: '#auto-chip',
      side: 'bottom',
      title: 'Understand the result',
      describe: (io) => {
        const auto = io.controller.getAutoSnapshot();
        const pct = auto.confidence != null ? ` (${Math.round(auto.confidence * 100)} %)` : '';
        const labels = { listening: 'Listening', settling: 'Stabilizing', stabilizing: 'Stabilizing', locked: 'Locked' };
        return `Listening waits for sound; Stabilizing refines the estimate; Locked means it has settled. Now: ${labels[auto.status] ?? 'Off'}${pct}.`;
      },
      task: 'Give it a moment with music playing — or press Next.',
      done: (io) => {
        const auto = io.controller.getAutoSnapshot();
        return `Estimate received: ${auto.display.bpm} BPM.`;
      },
      gate: 'autoReading',
    },
    {
      id: 'auto-steer',
      chapter: 'auto',
      element: '#tap-zone',
      side: 'bottom',
      title: 'Help Auto with Tap',
      description: 'Tap the beat you hear to guide Auto. For example, taps at 60 can help when Auto hears 120 BPM.',
      task: 'Tap the tempo YOU hear.',
      done: (io) =>
        io.flow.autoSteered
          ? 'Your taps were registered. Auto adjusted its tempo interpretation.'
          : 'Your taps were registered.',
      gate: 'steerTap',
      allowPageInteraction: true,
    },
    {
      id: 'auto-stop',
      chapter: 'auto',
      element: '#auto-toggle',
      side: 'bottom',
      title: 'Stop Auto',
      description: 'Stopping releases the microphone right away.',
      task: 'Press 🎤 to stop listening.',
      done: ({ flow }) => flow.autoWasRunning
        ? 'Stopped — the microphone is released.'
        : 'Auto is already off.',
      gate: 'autoStopped',
    },

    /* ---- Chapter 3 · The metronome ------------------------------------------ */
    {
      id: 'nav-metro',
      chapter: 'metronome',
      element: '#mode-metronome',
      side: 'bottom',
      title: 'Open the metronome',
      describe: (io) => `Your measured tempo follows along automatically.${viewHint(io)}`,
      task: 'Tap Metronome or swipe left.',
      done: 'You are in the metronome view.',
      gate: 'inMetro',
      requireView: 'metronome',
      /* Navigation is the user's exercise — never warp them (touch, tab
         and keys all stay live: the whole page is interactive here). */
      warpOnEntry: false,
      allowPageInteraction: true,
    },
    {
      id: 'metro-bpm',
      chapter: 'metronome',
      element: '#metro-bpm-input',
      side: 'top',
      title: 'Set an exact BPM',
      description: 'Type an exact tempo — or use − and + (hold to slide).',
      task: 'Type a tempo and press Enter or Go.',
      done: (io) => `Metronome set to ${io.controller.getMetronomeBpm()} BPM.`,
      gate: 'metroBpmEntered',
      requireView: 'metronome',
      allowPageInteraction: true,
    },
    {
      id: 'metro-start',
      chapter: 'metronome',
      element: '#metro-play',
      side: 'top',
      title: 'Start the metronome',
      describe: (io) =>
        io.controller.isMetronomePlaying()
          ? 'Already playing — that is the state we need.'
          : 'Beat one is accented, exactly like on stage.',
      task: 'Press ▶ Start.',
      done: 'The metronome is playing.',
      gate: 'metroOn',
      requireView: 'metronome',
      allowPageInteraction: true,
    },
    {
      id: 'metro-stop',
      chapter: 'metronome',
      element: '#metro-play',
      side: 'top',
      title: 'Stop the metronome',
      description: 'Pausing keeps you right here in the metronome.',
      task: 'Press ■ Stop.',
      done: 'Stopped.',
      gate: 'metroStopped',
      requireView: 'metronome',
      allowPageInteraction: true,
    },
    {
      id: 'metro-tap-tempo',
      chapter: 'metronome',
      element: '#metro-tapfield',
      side: 'top',
      title: 'Tap a new tempo',
      description: 'An alternative to typing: the stage is a tap-to-set pad.',
      task: 'Tap a new tempo directly on the stage — it applies from the third tap.',
      done: (io) => `New tempo applied: ${io.controller.getMetronomeBpm()} BPM.`,
      gate: 'metroTapped',
      requireView: 'metronome',
      allowPageInteraction: true,
    },
    {
      id: 'metro-restart',
      chapter: 'metronome',
      element: '#metro-play',
      side: 'top',
      title: 'Start again',
      description: 'Start again to hear the current tempo.',
      task: 'Press ▶ Start on your new tempo.',
      done: (io) => `Playing at ${io.controller.getMetronomeBpm()} BPM.`,
      gate: 'metroOnAgain',
      requireView: 'metronome',
      allowPageInteraction: true,
    },

    /* ---- Chapter 4 · Back to Tap, with the reference ------------------------ */
    {
      id: 'nav-back',
      chapter: 'reference',
      element: '#mode-tap',
      side: 'bottom',
      title: 'Return to Tap',
      describe: (io) =>
        'When you return to Tap, the metronome\u2019s latest BPM becomes your ' +
        `reference and playback stops.${viewHint(io)}`,
      task: 'Tap the Tap tab or swipe right.',
      done: (io) => `Reference set: ${io.controller.getEngineState().referenceBpm} BPM.`,
      gate: 'returnToTap',
      requireView: 'metronome',
      allowPageInteraction: true,
    },
    {
      id: 'compare-reference',
      chapter: 'reference',
      element: '#tap-zone',
      side: 'bottom',
      title: 'Compare with the reference',
      description:
        'The stage shows Ref: (reference), the measured BPM and the deviation ' +
        'with its color verdict.',
      task: 'Tap a new tempo to see whether you play faster or slower.',
      done: (io) => {
        const state = io.controller.getEngineState();
        const last = state.lastSeries;
        if (!last || last.deviation == null) return 'Deviation measured.';
        const sign = last.deviation > 0 ? '+' : '';
        return `Ref ${state.referenceBpm} — measured ${last.bpm} (${sign}${last.deviation} BPM).`;
      },
      gate: 'compared',
      allowPageInteraction: true,
    },
    ...commands,

    /* ---- The final bubble (no highlight, centered by Driver.js) ------------ */
    {
      chapter: null,
      element: undefined,
      side: undefined,
      title: 'You\u2019re ready! \u{1F389}',
      description:
        'You can now measure tempo, compare readings, use Auto-BPM and ' +
        'transfer tempo between Tap and the metronome.',
    },
  ];
}

/* -------------------------------------------------------------------- *
 * The driver factory — the impure half: DOM, driver.js and the app
 * controller hooks. Its pure data lives above.
 * -------------------------------------------------------------------- */

/** Farewell note when the tour library cannot load (CDN down, offline):
    a transient, non-blocking notice — the app keeps working as always. */
function showTransientNotice(text) {
  const box = document.createElement('div');
  box.className = 'tour-notice';
  box.setAttribute('role', 'status');
  box.textContent = text;
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 6000);
}

export function createOnboarding(controller) {
  /* ---------- lifecycle state ---------- */
  const isFinalStep = (step) => !step.chapter && step.element === undefined;
  let driverObj = null; // the Driver.js instance while a tour runs
  let activeIndex = -1; // which tour step the driver is showing
  let session = null; // { snapshot } for the CURRENT tour session
  let finished = false; // cleanup already ran (idempotence guard)
  let turningDown = false; // destroy() is ours — driver hooks stay quiet
  let starting = false; // a startTour is in flight — no double instance
  let removePopoverGuards = null;
  let observePopover = null;
  let keepPractice = false;
  /** Task + status rows (and checklist rows) of the ACTIVE step's
      popover — re-created by onPopoverRender for every step. */
  let taskRefs = { taskEl: null, statusEl: null, checklistRows: null, descriptionEl: null, index: -1 };

  const flow = {
    tappedWithAuto: false,
    autoBpmBeforeTaps: null,
    autoSteered: false, // a reading CONFIRMED the tap steering (viaTap)
    autoWasRunning: false,
    autoPermissionDenied: false,
    metroStopped: false,
    metroRestarted: false,
    metroBpmEntered: null,
    metroTempoApplied: null,
    handoffBpm: null,
    comparisonStart: null,
    keysSaved: false,
    pedalCodes: new Set(), // distinct KeyboardEvent.codes seen in the verify step
    userReset: false,
    /** Indexes of steps whose task the user completed (Back shows ✓). */
    completed: new Set(),
    /** Checklist item ids completed for the ACTIVE step. */
    checklistDone: new Set(),
  };

  /** The step definitions of the RUNNING tour (set at start; the gates
      and popover decorations read it). */
  let tourSteps = [];

  /** Everything the describe/done functions may read. Passed to their
      calls as `io`; never stale (functions read live state). */
  const io = { flow, controller };

  function resetFlow() {
    flow.tappedWithAuto = false;
    flow.autoBpmBeforeTaps = null;
    flow.autoSteered = false;
    flow.autoWasRunning = controller.getAutoSnapshot().running;
    flow.autoPermissionDenied = false;
    flow.metroStopped = false;
    flow.metroRestarted = false;
    flow.metroBpmEntered = null;
    flow.metroTempoApplied = null;
    flow.handoffBpm = null;
    flow.comparisonStart = null;
    flow.keysSaved = false;
    flow.pedalCodes = new Set();
    flow.userReset = false;
    flow.completed = new Set();
    flow.checklistDone = new Set();
  }

  /* ---------- the interactive-step gate table ---------- */
  // `on` names the notify() event that can complete a step; `when` is a
  // LIVE-STATE predicate re-checked on every event AND on step entry, so
  // a task already satisfied by real application state shows its ✓ at
  // once and a stale event can never complete a step.

  const measured = (state) => state.liveBpm != null && state.tapCount >= 4;
  const gates = {
    tap4: {
      on: 'tap',
      when: () => {
        const state = controller.getEngineState();
        return state.series.length > 0 || measured(state);
      },
    },
    locked1: {
      on: 'series-locked',
      when: () => controller.getEngineState().series.length > 0,
    },
    tapSecond: {
      on: 'tap',
      // The second series exists OR is in progress with its OWN taps —
      // taps of the first series never count (they are before the lock).
      when: () => {
        const state = controller.getEngineState();
        return (
          state.series.length >= 2 ||
          (state.series.length === 1 && measured(state))
        );
      },
    },
    locked2: {
      on: 'series-locked',
      when: () => controller.getEngineState().series.length >= 2,
    },
    triedReset: {
      on: 'reset',
      // Survives happening BEFORE the step is reached (§9: reach the
      // state, not the click).
      when: () => {
        const state = controller.getEngineState();
        return flow.userReset && state.phase === 'idle' && state.referenceBpm == null;
      },
    },
    autoOn: {
      on: 'auto',
      when: () => controller.getAutoSnapshot().running,
    },
    autoReading: {
      on: 'auto-reading',
      when: () => {
        const auto = controller.getAutoSnapshot();
        return auto.running && auto.display != null;
      },
    },
    steerTap: {
      on: 'tap',
      when: () => flow.tappedWithAuto,
    },
    autoStopped: {
      on: 'auto',
      when: () => {
        const auto = controller.getAutoSnapshot();
        return !auto.running && !auto.starting;
      },
    },
    inMetro: {
      on: 'mode',
      when: () => controller.getCurrentMode() === 'metronome',
    },
    metroBpmEntered: {
      on: 'metro-bpm',
      when: () => flow.metroBpmEntered === controller.getMetronomeBpm(),
    },
    metroOn: {
      on: 'metro-start',
      when: () => controller.isMetronomePlaying(),
    },
    metroStopped: {
      on: 'metro-stop',
      when: () => !controller.isMetronomePlaying() && controller.getCurrentMode() === 'metronome',
    },
    metroTapped: {
      on: 'metro-tap',
      when: () => flow.metroTempoApplied === controller.getMetronomeBpm(),
    },
    metroOnAgain: {
      on: 'metro-start',
      // Playing again after the tap-to-set/stop exercise.
      when: () =>
        controller.isMetronomePlaying() && (flow.metroRestarted ||
          (flow.metroStopped && flow.metroTempoApplied === controller.getMetronomeBpm())),
    },
    returnToTap: {
      on: 'mode',
      // Only the app's REAL handoff result completes this: Tap view, click
      // stopped, reference seeded (plain ←/→ never stops the click, so it
      // cannot fake it).
      when: () => {
        const state = controller.getEngineState();
        return (
          controller.getCurrentMode() === 'tap' &&
          !controller.isMetronomePlaying() &&
          flow.handoffBpm != null &&
          state.referenceBpm === flow.handoffBpm
        );
      },
    },
    compared: {
      on: 'series-locked',
      when: () => {
        const state = controller.getEngineState();
        return state.series.length > flow.comparisonStart && state.lastSeries?.deviation != null;
      },
    },
    keysSaved: {
      on: 'keys',
      // The user went through Settings and pressed Save — THEIR explicit
      // change, which per spec is kept (staged settings do the rest).
      when: () => flow.keysSaved,
    },
    pedalCodes: {
      on: 'pedal-press',
      // "Press each pedal": two DISTINCT keys (Next stays available for
      // a single-pedal user).
      when: () => flow.pedalCodes.size >= 2,
    },
  };

  /* ---------- welcome dialog (first start) ---------- */

  function welcome() {
    return document.getElementById('welcome-dialog');
  }

  function openWelcome() {
    chosenMethod = loadOnboardingState().controlMethod;
    reflectChosenMethod();
    const methodPanel = document.getElementById('welcome-method');
    const continueButton = document.getElementById('welcome-continue');
    if (methodPanel) methodPanel.hidden = true;
    if (continueButton) continueButton.hidden = false;
    welcome()?.showModal();
  }

  function maybeShowWelcomeAtStartup() {
    if (shouldAutoShowOnboarding(loadOnboardingState())) openWelcome();
  }

  function closeWelcome() {
    const dialog = welcome();
    if (dialog?.open) dialog.close();
  }

  /** The chosen control method inside the welcome dialog (Touchscreen
      default). Persisted when the user presses Start. */
  let chosenMethod = 'touchscreen';

  function reflectChosenMethod() {
    for (const method of ['touchscreen', 'keyboard', 'pedals']) {
      const button = document.getElementById(`welcome-method-${method}`);
      button?.setAttribute('aria-pressed', String(method === chosenMethod));
    }
  }

  function wireWelcomeOnce() {
    const dialog = welcome();
    if (!dialog || dialog.dataset.ttWired) return;
    dialog.dataset.ttWired = 'true';
    for (const method of ['touchscreen', 'keyboard', 'pedals']) {
      document
        .getElementById(`welcome-method-${method}`)
        ?.addEventListener('click', (event) => {
          event.currentTarget?.blur?.();
          chosenMethod = method;
          reflectChosenMethod();
        });
    }
    reflectChosenMethod();

    document.getElementById('welcome-continue')?.addEventListener('click', (event) => {
      const methodPanel = document.getElementById('welcome-method');
      if (!methodPanel) return;
      methodPanel.hidden = false;
      event.currentTarget.hidden = true;
      document.getElementById(`welcome-method-${chosenMethod}`)?.focus();
    });

    document
      .getElementById('welcome-start')
      ?.addEventListener('click', () => {
        closeWelcome();
        const state = loadOnboardingState();
        saveOnboardingState({ ...state, controlMethod: chosenMethod });
        startTour({ fromStep: 0 });
      });
    document.getElementById('welcome-later')?.addEventListener('click', (event) => {
      event.currentTarget?.blur?.();
      // "Not now": NOTHING is persisted — the dialog returns next start.
      closeWelcome();
    });
    document.getElementById('welcome-never')?.addEventListener('click', (event) => {
      event.currentTarget?.blur?.();
      const state = loadOnboardingState();
      saveOnboardingState({ ...state, optedOut: true, controlMethod: chosenMethod });
      closeWelcome();
    });
    // Esc / backdrop cancel close the dialog natively — the same as
    // "Not now": nothing is persisted, the dialog returns next start.
  }

  /* ---------- Settings → Help & Introduction ---------- */

  function wireHelpSectionOnce() {
    // Document-level wire-once: repeated initOnboarding calls (the app
    // creates one instance; tests create many) must not stack handlers
    // on the same Help elements — a click would start N tours.
    const helpFieldset = document.getElementById('help-section');
    if (!helpFieldset || helpFieldset.dataset.ttWired) return;
    helpFieldset.dataset.ttWired = 'true';
    // Chapter buttons: the tail chapters imply their control method for
    // THAT run (a touchscreen user can still open the pedal setup from
    // here); the stored preference is untouched by these overrides.
    const bind = (id, chapterId, methodOverride) => {
      document.getElementById(id)?.addEventListener('click', (event) => {
        event.currentTarget?.blur?.();
        closeWelcome();
        controller.closeSettingsDialogIfOpen();
        startTour({ chapter: chapterId, method: methodOverride });
      });
    };
    bind('help-full', null, undefined);
    bind('help-tap', 'tap', undefined);
    bind('help-auto', 'auto', undefined);
    bind('help-metro', 'metronome', undefined);
    bind('help-reference', 'reference', undefined);
    bind('help-pedals', 'pedals', 'pedals');
    bind('help-keys', 'keys', 'keyboard');

    // Control method switcher: immediate (like the pedal-behavior row),
    // changes only FUTURE tours' wording, never app capabilities.
    for (const method of ['touchscreen', 'keyboard', 'pedals']) {
      document.getElementById(`help-method-${method}`)?.addEventListener('click', (event) => {
        event.currentTarget?.blur?.();
        const state = loadOnboardingState();
        saveOnboardingState({ ...state, controlMethod: method });
        refreshHelpSection();
      });
    }

    // "Show automatically at next start" — checked iff the welcome dialog
    // would auto-show. Toggling on re-activates after "Don't show again".
    const checkbox = document.getElementById('help-auto-show');
    if (checkbox) {
      checkbox.addEventListener('change', () => {
        const state = loadOnboardingState();
        if (checkbox.checked) {
          saveOnboardingState({ ...state, completed: false, optedOut: false });
        } else {
          saveOnboardingState({ ...state, optedOut: true });
        }
      });
    }
  }

  /** Sync the Help controls with the stored state (main.js calls this on
      every settings-dialog open). */
  function refreshHelpSection() {
    const state = loadOnboardingState();
    const checkbox = document.getElementById('help-auto-show');
    if (checkbox) checkbox.checked = shouldAutoShowOnboarding(state);
    for (const method of ['touchscreen', 'keyboard', 'pedals']) {
      document
        .getElementById(`help-method-${method}`)
        ?.setAttribute('aria-pressed', String(state.controlMethod === method));
    }
  }

  /* ---------- driver loading (lazy, pinned) ---------- */

  let assetsPromise = null;
  function ensureDriverAssets() {
    if (!assetsPromise) {
      assetsPromise = (async () => {
        const urls = driverAssetOverride ?? { esm: DRIVER_ESM_URL, css: DRIVER_CSS_URL };
        // CSS: injected once, only when a tour actually runs.
        if (!document.querySelector('link[data-driver-css]')) {
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = urls.css;
          link.dataset.driverCss = 'true';
          const loaded = new Promise((resolve, reject) => {
            link.addEventListener('load', resolve, { once: true });
            link.addEventListener('error', () => {
              link.remove();
              reject(new Error('driver css failed'));
            }, { once: true });
          });
          document.head.appendChild(link);
          await loaded;
        }
        const mod = await import(urls.esm);
        if (typeof mod?.driver !== 'function') {
          throw new Error('driver.js exports no driver()');
        }
        return mod.driver;
      })();
      // A failed load must be retryable on the next start attempt.
      assetsPromise.catch(() => {
        assetsPromise = null;
      });
    }
    return assetsPromise;
  }

  /* ---------- progression: complete in place, never auto-advance ---------- */

  /** Show the green ✓ + confirmation on the CURRENT step's popover. */
  function applyDoneDisplay(index) {
    if (taskRefs.index !== index || !taskRefs.statusEl) return;
    const step = tourSteps[index];
    if (!step?.done) return;
    if (taskRefs.taskEl) taskRefs.taskEl.hidden = true;
    taskRefs.statusEl.classList.add('tt-done');
    taskRefs.statusEl.textContent = `\u2713 ${typeof step.done === 'function' ? step.done(io) : step.done}`;
  }

  /** A gate says the user did the task. Mark the step done and show the
      confirmation — the user presses Next THEMSELVES. */
  function markStepComplete(index) {
    if (index < 0 || !tourSteps[index]?.task) return;
    if (flow.completed.has(index)) return;
    flow.completed.add(index);
    applyDoneDisplay(index);
  }

  function evaluateGate(step, index, event) {
    if (!step?.gate) return false;
    const gate = gates[step.gate];
    if (!gate) return false;
    if (event && event.type !== gate.on) return false;
    const verdict = gate.when(io);
    if (verdict !== true) return false;
    markStepComplete(index);
    return true;
  }

  /** Checklist support (pedal practice): the active step's items check
      off as their state is reached; all done completes the step. With
      `event == null` (step entry) only items marked allowEntry may
      complete — practice actions need their real event. */
  function updateChecklist(event) {
    const step = tourSteps[activeIndex];
    const checklist = step?.checklist;
    if (!checklist?.length) return;
    const item = checklist.find(({ id }) => !flow.checklistDone.has(id));
    if (!event || !item || item.on !== event.type || (item.action && item.action !== event.action) || !item.when(io)) return;
    flow.checklistDone.add(item.id);
    taskRefs.checklistRows?.[item.id]?.classList.add('tt-done');
    if (flow.checklistDone.size === checklist.length) markStepComplete(activeIndex);
  }

  /**
   * main.js feeds the app's EXISTING events here.
   */
  function notify(event) {
    if (!driverObj?.isActive()) return;
    const index = driverObj.getActiveIndex();
    const step = tourSteps[index];
    const auto = controller.getAutoSnapshot();

    switch (event.type) {
      case 'tap':
        if (step?.id === 'auto-steer' && auto.running) {
          if (!flow.tappedWithAuto) flow.autoBpmBeforeTaps = event.previousAutoBpm ?? null;
          flow.tappedWithAuto = true;
        }
        break;
      case 'auto':
        if (auto.running) {
          flow.autoWasRunning = true;
          flow.autoPermissionDenied = false;
        }
        break;
      case 'auto-error':
        if (event.kind === 'permission') flow.autoPermissionDenied = true;
        break;
      case 'pedal-press':
        if (step?.id === 'ped-verify' && event.code) flow.pedalCodes.add(event.code);
        break;
      case 'metro-bpm':
        flow.metroBpmEntered = controller.getMetronomeBpm();
        flow.metroTempoApplied = null;
        break;
      case 'metro-tap':
        flow.metroTempoApplied = controller.getMetronomeBpm();
        flow.metroBpmEntered = null;
        break;
      case 'metro-stop':
        flow.metroStopped = true;
        flow.metroRestarted = false;
        break;
      case 'metro-start':
        if (step?.id === 'metro-restart') flow.metroRestarted = true;
        break;
      case 'keys':
        flow.keysSaved = true;
        break;
      case 'reset':
        flow.userReset = true;
        flow.handoffBpm = null;
        flow.comparisonStart = null;
        for (const id of ['tap-first', 'series-lock', 'series-two-taps', 'series-two-lock', 'nav-back', 'compare-reference']) {
          flow.completed.delete(tourSteps.findIndex((definition) => definition.id === id));
        }
        break;
      case 'mode':
        if (event.handoffBpm != null) {
          flow.handoffBpm = event.handoffBpm;
          flow.comparisonStart = controller.getEngineState().series.length;
          flow.completed.delete(tourSteps.findIndex((definition) => definition.id === 'compare-reference'));
        }
        // The view change may hide the highlighted element (the other
        // mode's DOM vanishes) — microtask: setMode can run INSIDE a
        // driver hook (the view warp in handleStepEntered).
        queueMicrotask(() => {
          if (driverObj?.isActive()) driverObj.refresh();
        });
        break;
      default:
        /* gates read live state; nothing to bookkeep */
        break;
    }

    if (step?.id === 'auto-steer' && flow.tappedWithAuto && auto.running && auto.display?.viaTap &&
        Number.isFinite(auto.analyzedBpm) && auto.display.bpm !== Math.round(auto.analyzedBpm) &&
        auto.display.bpm !== flow.autoBpmBeforeTaps) {
      flow.autoSteered = true;
    }
    evaluateGate(step, index, event);
    updateChecklist(event);
    // State-aware descriptions must track LIVE state, not the entry-time
    // snapshot: re-run describe after every event while the popover is up.
    if (tourSteps[index]?.describe && taskRefs.index === index && taskRefs.descriptionEl) {
      taskRefs.descriptionEl.textContent = tourSteps[index].describe(io);
    }

    // The two-phase steer confirmation: "Your taps were registered." may
    // be upgraded to "Auto adjusted its tempo interpretation." ONLY when
    // a viaTap reading actually confirmed the steering.
    if (
      step?.id === 'auto-steer' &&
      flow.autoSteered &&
      flow.completed.has(index)
    ) {
      applyDoneDisplay(index);
    }
  }

  /* ---------- per-step lifecycle: enters, exits, popover extras ---------- */

  /** onPopoverRender: task + status rows (and checklist rows), then the
      custom final buttons. Children are created, never innerHTML. Every
      handler blurs its button right away — a focused button would make
      isFormTarget() in main.js swallow the pedal arrows.

      CRITICAL (navigation bug): in driver.js 1.14.0 `footerButtons` IS
      the `.driver-popover-navigation-btns` container — it HOLDS the
      built-in Back and Next buttons. Our controls are appended and
      deduplicated by a data tag — never replaceChildren(). */
  function decoratePopover(step, popover, index) {
    for (const existing of [...popover.footerButtons.children]) {
      if (existing.dataset?.ttCustom) existing.remove();
    }
    // Deduplicate the state-aware description injection below (driver may
    // render the popover more than once per step).
    for (const existing of [...popover.wrapper.children]) {
      if (existing.dataset?.ttInjected) existing.remove();
    }
    taskRefs = { taskEl: null, statusEl: null, checklistRows: null, index };

    // State-aware description: overwrite driver's static copy with the
    // LIVE state text (the tour never invents example values).
    if (popover.description) {
      if (typeof step.describe === 'function') {
        popover.description.textContent = step.describe(io);
      }
      taskRefs.descriptionEl = popover.description;
    }

    // --- task line + completion status (interactive steps only) ---
    if (step.task) {
      const taskEl = document.createElement('div');
      taskEl.className = 'tt-tour-task';
      taskEl.dataset.ttInjected = 'task';
      const label = document.createElement('strong');
      label.textContent = 'Your task:';
      const tail = document.createElement('span');
      tail.textContent = ` ${step.task}`;
      taskEl.append(label, tail);

      const statusEl = document.createElement('div');
      statusEl.className = 'tt-tour-status';
      statusEl.dataset.ttInjected = 'status';
      statusEl.setAttribute('role', 'status');

      // Between the description and the footer, in Driver's own wrapper.
      const host = popover.description.parentElement ?? popover.wrapper;
      host.insertBefore(statusEl, popover.footer);
      host.insertBefore(taskEl, statusEl);

      taskRefs.taskEl = taskEl;
      taskRefs.statusEl = statusEl;
      taskRefs.index = index;
      if (flow.completed.has(index)) applyDoneDisplay(index);
    }

    // --- checklist rows (pedal practice) — after the description row ---
    if (step.checklist) {
      const list = document.createElement('ul');
      list.className = 'tt-tour-checklist';
      list.dataset.ttInjected = 'checklist';
      const rows = {};
      for (const item of step.checklist) {
        const row = document.createElement('li');
        row.dataset.item = item.id;
        row.textContent = typeof item.label === 'function' ? item.label(io) : item.label;
        if (flow.checklistDone.has(item.id)) row.classList.add('tt-done');
        list.appendChild(row);
        rows[item.id] = row;
      }
      const host = popover.description.parentElement ?? popover.wrapper;
      host.insertBefore(list, popover.footer);
      taskRefs.checklistRows = rows;
    }

    // --- final bubble's custom buttons (the way forward there) ---
    if (isFinalStep(step)) {
      const keep = document.createElement('label');
      keep.className = 'tt-tour-keep';
      keep.dataset.ttInjected = 'keep';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = keepPractice;
      checkbox.addEventListener('change', () => { keepPractice = checkbox.checked; });
      const label = document.createElement('span');
      label.textContent = ' Keep this practice session instead of restoring the original';
      keep.append(checkbox, label);
      popover.wrapper.insertBefore(keep, popover.footer);
      const again = document.createElement('button');
      again.className = 'tt-tour-btn';
      again.type = 'button';
      again.dataset.ttCustom = 'true';
      again.textContent = 'Restart introduction';
      again.addEventListener('click', () => {
        again.blur();
        finishTour();
        void startTour();
      });
      const done = document.createElement('button');
      done.className = 'tt-tour-btn tt-tour-btn-primary';
      done.type = 'button';
      done.dataset.ttCustom = 'true';
      done.textContent = 'Start using TapTempo';
      done.addEventListener('click', () => {
        done.blur();
        finishTour({ completed: !session?.chapter, keep: keepPractice });
      });
      popover.footerButtons.append(again, done);
    }
  }

  /** Attach the discreet "Skip chapter" text link (progress side of the
      footer). Sits OUTSIDE the primary navigation: Next stays the one
      obvious way forward. Tagged + deduplicated across re-renders. */
  function attachSkipLink(popover, index) {
    for (const existing of [...popover.footer.children]) {
      if (existing.dataset?.ttCustom === 'skip') existing.remove();
    }
    const chapterId = tourSteps[index]?.chapter;
    if (chapterId == null) return;
    // Find the START of the NEXT chapter in the built list (tail sizes
    // differ per control method — derived, never hardcoded).
    let target = null;
    for (let i = index + 1; i < tourSteps.length; i++) {
      if (tourSteps[i].chapter !== chapterId) {
        target = i;
        break;
      }
    }
    if (target == null) return;
    const skip = document.createElement('button');
    skip.className = 'tt-tour-link';
    skip.type = 'button';
    skip.dataset.ttCustom = 'skip';
    skip.textContent = 'Skip chapter';
    skip.setAttribute('aria-label', `Skip to the next chapter (step ${target + 1})`);
    skip.addEventListener('click', () => {
      skip.blur();
      driverObj.moveTo(target);
    });
    if (popover.progress?.parentElement === popover.footer) {
      popover.footer.insertBefore(skip, popover.progress);
    } else {
      popover.footer.appendChild(skip);
    }
  }

  /** Leaving the Auto-stop step = leaving chapter 2: the mic goes with
      it and Auto is NEVER restarted later in the tour (spec). */
  function onLeaveStep(index, nextIndex) {
    if (tourSteps[index]?.chapter === 'auto' && tourSteps[nextIndex]?.chapter !== 'auto') controller.stopAuto();
  }

  function handleStepEntered(index) {
    if (activeIndex >= 0 && activeIndex !== index) onLeaveStep(activeIndex, index);
    if (tourSteps[activeIndex]?.id !== 'ped-practice' && tourSteps[index]?.id === 'ped-practice' &&
        !flow.completed.has(index)) flow.checklistDone.clear();
    activeIndex = index;
    taskRefs = { taskEl: null, statusEl: null, checklistRows: null, index: -1 };

    const step = tourSteps[index];
    if (!step) return;

    // Wrong view for a teaching step → warping the VIEW brings the user
    // over (a pure navigation). Steps whose exercise IS the navigation
    // are exempt (warpOnEntry:false).
    const view = requiredView(step);
    if (view && controller.getCurrentMode() !== view) {
      controller.goToView(view);
    }

    if (step.id === 'compare-reference' && flow.comparisonStart == null) {
      flow.comparisonStart = controller.getEngineState().series.length;
    }
    // Every gate is evaluated on entry: a task already satisfied by real
    // state shows its ✓ immediately. Checklist items check from live
    // state too.
    evaluateGate(step, index, null);
  }

  function requiredView(step) {
    if (step.warpOnEntry === false) return null;
    if (step.id === 'nav-back' && gates.returnToTap.when()) return null;
    if (step.chapter === 'tap' || step.chapter === 'auto' || step.id === 'compare-reference') return 'tap';
    return step.requireView;
  }

  /* ---------- final cleanup — idempotent, always safe ---------- */

  function finishTour({ completed = false, keep = false } = {}) {
    if (finished) return;
    finished = true;
    turningDown = true;

    detachDriver(); // destroy the driver instance + document blur guards

    // §Avslutning: stop active auto (mic release), stop the metronome.
    controller.stopAuto();
    controller.stopMetronomeIfPlaying();

    // Put the user's pedal role back if the tour session borrowed it.
    const originalPedal = session?.snapshot.pedalBehavior;
    if (originalPedal != null && controller.getPedalBehavior() !== originalPedal) {
      controller.setPedalBehavior(originalPedal);
    }

    const snapshot = session?.snapshot ?? null;
    if (planRestore(snapshot, keep) === 'restore') {
      controller.restoreSnapshot(snapshot);
    } else if (keep) {
      controller.keepPractice?.();
    }

    if (completed) {
      const state = loadOnboardingState();
      saveOnboardingState({ ...state, completed: true });
    }

    tourSteps = [];
    session = null;
    activeIndex = -1;
    turningDown = false;
    controller.renderAll(); // repaint with the restored state
  }

  /* ---------- start / restart ---------- */

  /** Detach the driver INSTANCE (popover buttons can no longer take
      focus). Document-level blur guards come and go with the tour. */
  function detachDriver() {
    if (driverObj) {
      try {
        driverObj.destroy();
      } catch {
        /* already gone */
      }
      driverObj = null;
    }
    removePopoverGuards?.();
    removePopoverGuards = null;
  }

  function attachPopoverGuards() {
    const click = (event) => {
      const button = event.target?.closest?.('.driver-popover button');
      if (button && event.detail > 0) queueMicrotask(() => button.blur());
    };
    document.addEventListener('click', click, true);
    const removeDock = attachPopoverDock();
    removePopoverGuards = () => {
      document.removeEventListener('click', click, true);
      removeDock();
    };
  }

  function attachPopoverDock() {
    // Reserve room in the app grid for Driver's own controls. Positioning
    // against the visual viewport keeps them above an onscreen keyboard.
    const viewport = globalThis.visualViewport;
    if (typeof ResizeObserver !== 'function') return () => {};
    const body = document.body;
    let panel;
    let frame = null;
    let layout = '';
    const sync = () => {
      frame = null;
      if (!panel) return;
      const height = Math.round(viewport?.height ?? window.innerHeight);
      const top = Math.round(viewport?.offsetTop ?? 0);
      const compact = height < 460;
      body.classList.toggle('tt-tour-compact', compact);
      body.style.setProperty('--tt-tour-height', `${height}px`);
      body.style.setProperty('--tt-tour-top', `${top}px`);
      const reserved = Math.ceil(panel.getBoundingClientRect().height) + 10;
      const next = `${height}/${top}/${reserved}`;
      if (next === layout) return;
      layout = next;
      body.style.setProperty('--tt-tour-reserve', `${reserved}px`);
      driverObj?.refresh();
    };
    const schedule = () => {
      if (frame == null) frame = requestAnimationFrame(sync);
    };
    const observer = new ResizeObserver(schedule);
    body.classList.add('tt-tour-docked');
    observePopover = (el) => {
      if (el !== panel) {
        observer.disconnect();
        panel = el;
        observer.observe(el);
      }
      schedule();
    };
    window.addEventListener('resize', schedule);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    return () => {
      observePopover = null;
      observer.disconnect();
      if (frame != null) cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      body.classList.remove('tt-tour-docked', 'tt-tour-compact');
      for (const name of ['height', 'top', 'reserve']) body.style.removeProperty(`--tt-tour-${name}`);
    };
  }

  async function startTour({ fromStep, chapter, method } = {}) {
    if (starting) return; // one start at a time; a second press just waits
    starting = true;
    try {
      // The effective control method for THIS run: the Help overrides
      // (pedal setup / keyboard shortcuts) force their own tail; normal
      // starts use the stored preference.
      const controlMethod = method ?? loadOnboardingState().controlMethod;

      // A running tour re-started from Settings: chapter-end duties for
      // wherever it was parked, then rebuild. The SESSION snapshot is
      // kept (guide data since the first start dies at cleanup). The
      // teardown sits under turningDown so the old driver's onDestroyed
      // hook cannot trigger a mid-restart finishTour.
      if (driverObj) {
        turningDown = true;
        if (activeIndex >= 0) onLeaveStep(activeIndex, -1);
        detachDriver();
        activeIndex = -1;
        turningDown = false;
      }

      const driver = await ensureDriverAssets(); // dynamic, pinned, retryable
      if (!session) {
        session = { snapshot: controller.getSnapshot(), chapter };
      }
      keepPractice = false;
      resetFlow();
      session.chapter = chapter;
      finished = false;

      const build = {
        tapKey: controller.keyLabel('tapStop') ?? 'Unbound',
        contextKey: controller.keyLabel('contextAction') ?? 'Unbound',
        prevKey: controller.keyLabel('prevView') ?? 'Unbound',
        nextKey: controller.keyLabel('nextView') ?? 'Unbound',
        autoKey: controller.keyLabel('toggleAuto') ?? 'Unbound',
        resetKey: controller.keyLabel('resetAll') ?? 'Unbound',
        controlMethod,
        greenBpm: controller.getThresholds().green,
        yellowBpm: controller.getThresholds().yellow,
        timeoutSeconds: controller.getTimeoutSeconds(),
      };
      const allSteps = buildTourSteps(build);
      const defs = chapter
        ? [
            ...allSteps.filter((step) => step.chapter === chapter),
            { ...allSteps.at(-1), title: 'Chapter complete', description: 'Return to TapTempo or start the full introduction.' },
          ]
        : allSteps;
      tourSteps = defs;
      const targetIndex = Math.max(0, Math.min(fromStep ?? 0, defs.length - 1));

      // Stage the app: chrome back, dialogs closed, start in the view of
      // the target step — but only what THAT step requires (its own
      // `requireView`; a step whose exercise IS the navigation, or one
      // without a view, stages nothing specific — Tap is the home view).
      controller.exitImmersiveIfActive();
      controller.closeSettingsDialogIfOpen();
      closeWelcome();
      const targetDef = defs[targetIndex];
      const stageView = requiredView(targetDef);
      if (stageView) controller.goToView(stageView);

      const driverSteps = defs.map((def) => ({
        // Driver measures the target before its highlight hook.
        element: def.element ? () => {
          const view = requiredView(def);
          if (view && controller.getCurrentMode() !== view) controller.goToView(view);
          return document.querySelector(def.element);
        } : undefined,
        popover: {
          title: def.title,
          description: def.describe ? def.describe(io) : def.description,
          side: def.side,
          align: def.align ?? 'center',
          /* Every step: Back + Next + Close. The final bubble has no
             "next" — its custom buttons (below) ARE the way forward. */
          showButtons: isFinalStep(def) ? ['previous', 'close'] : ['next', 'previous', 'close'],
        },
        disableActiveInteraction: false, // the tour never blocks real use
        /* Interactive chapters keep the WHOLE page tappable (tabs,
           swipes, BPM row, play/stop, pedals' UI targets): driver
           toggles body.driver-page-interactive per step, which frees the
           overlay paths and every page element from pointer-events:none.
           Other steps keep the dimmed, focused overlay. */
        allowPageInteraction: def.allowPageInteraction === true,
      }));

      attachPopoverGuards();
      driverObj = driver({
        steps: driverSteps,
        popoverClass: POPOVER_CLASS,
        animate: !controller.reducedMotion,
        overlayColor: '#000000',
        overlayOpacity: 0.65,
        allowClose: true,
        allowKeyboardControl: false, // ←/→/↑/↓ belong to the app + pedals
        overlayClickBehavior: 'none', // a stray tap must not kill the tour
        allowScroll: false,
        scrollIntoView: false,
        focus: 'none', // never steal focus from what the user operates
        stagePadding: 6,
        stageRadius: 10,
        showProgress: true,
        progressText: 'Step {{current}} of {{total}}',
        nextBtnText: 'Next',
        prevBtnText: 'Back',
        doneBtnText: 'Finish',
        closeBtnLabel: 'Close',
        onHighlightStarted: (_el, _step, opts) => {
          const index = typeof opts?.index === 'number'
            ? opts.index
            : driverObj?.getActiveIndex();
          if (typeof index === 'number') handleStepEntered(index);
        },
        onPopoverRender: (popover, opts) => {
          const index = typeof opts?.index === 'number'
            ? opts.index
            : driverObj?.getActiveIndex();
          if (typeof index === 'number' && defs[index]) {
            decoratePopover(defs[index], popover, index);
            attachSkipLink(popover, index);
            observePopover?.(popover.wrapper);
          }
        },
        onDestroyed: () => {
          // ✕ or any teardown we did not start: quiet cleanup, no
          // completion mark. Our own destroy runs with turningDown=true
          // and is a no-op here (finishTour guards).
          if (turningDown) return;
          finishTour({ completed: false });
        },
      });

      driverObj.drive(targetIndex);
    } catch {
      // Anything here means the tour could not start (offline CDN, blocked
      // import…): a notice tells the user why the tour did not open, the
      // app itself is unaffected.
      if (session) finishTour();
      showTransientNotice(
        'The interactive introduction could not load (network is needed for the Driver.js library). ' +
          'TapTempo itself works as always — try the tour again when you are back online.',
      );
    } finally {
      starting = false; // a failed or finished start clears the gate again
    }
  }

  function isActive() {
    return Boolean(driverObj?.isActive());
  }

  function initOnboarding() {
    wireWelcomeOnce();
    wireHelpSectionOnce();
  }

  return {
    initOnboarding,
    maybeShowWelcomeAtStartup,
    startTour,
    notify,
    isActive,
    usesNavigationHandoff: () => ['nav-metro', 'nav-back', 'ped-practice'].includes(tourSteps[activeIndex]?.id),
    isVerifyingPedals: () => tourSteps[activeIndex]?.id === 'ped-verify',
    refreshHelpSection,
    finishTour,
  };
}
