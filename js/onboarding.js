/**
 * onboarding.js — the interactive introduction ("guided tour").
 *
 * The ONLY module that knows Driver.js (pinned to 1.14.0 from jsDelivr —
 * the exact lazy-import pattern js/autoBpm.js uses for its analysis
 * library, so a CDN outage becomes an explainable error and the app
 * itself never pays for the library until the tour runs). Everything
 * else routes through a narrow controller handed in by main.js:
 *
 *   const onboarding = createOnboarding(controller);
 *   onboarding.initOnboarding();       // wires the welcome dialog once
 *   onboarding.notify({ type: 'tap' }); // main.js feeds existing events
 *   onboarding.isActive();
 *
 * Teaching-by-doing contract:
 * - The tour NEVER performs a learning action for the user. The mic is
 *   started only by the real Auto button press, modes are switched only
 *   by the user (swipe / tabs / keys), the metronome starts only by its
 *   own button. The tour just reacts to the app's real events.
 * - Interactive steps advance on app events (a valid tap count, a locked
 *   series, auto reading, mode change, metronome start/stop) with a
 *   SHORT settle delay — never on a bare timer as the only method — and
 *   every step keeps a working Next button so the tour can never trap
 *   the user (no music, denied mic, changed mind: always a way forward).
 * - The tour's measurements are ISOLATED from user data: before the
 *   tour the current series list / auto graph points / metronome BPM /
 *   pedal role are snapshotted; afterwards the snapshot is restored,
 *   unless the user pressed Reset all themself mid-tour (their resets
 *   win — resurrecting data the user erased would be worse). See
 *   planRestore() (pure, tested).
 * - Cleanup (both natural end and a mid-tour quit) stops Auto + releases
 *   the mic, stops a playing metronome, restores the pedal role and the
 *   snapshot, clears every timer and tears down every listener of its
 *   own. Ordinary app use is never blocked afterwards.
 *
 * WHY disable Driver's own keyboard control unconditionally: ←/→ and
 * ↑/↓ are BOUND PEDAL / app actions (view switching, tap). Driver's
 * arrow-key navigation would drive the tour AND the app at once. All
 * buttons that appear inside the driver popover are blurred on
 * focusin/click for the same reason every app button blurs itself: a
 * focused button would make isFormTarget() swallow pedal arrows in
 * main.js.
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

/** driver.js shows the current step here; the popover classes below are
    themed in styles.css (dark, translucent, accent ring). */
const POPOVER_CLASS = 'tt-popover';

/** The wheel's chapter table: ids must match buildTourSteps chapters.
    Exported because Settings → Help starts single chapters from here. */
export const ONBOARDING_CHAPTERS = [
  { id: 'tap', label: 'Learn: Tap', startStep: 0 },
  { id: 'auto', label: 'Learn: Auto', startStep: 8 },
  { id: 'metronome', label: 'Learn: the metronome', startStep: 12 },
  { id: 'reference', label: 'Learn: the reference BPM', startStep: 17 },
];

/**
 * Should pre-existing data come back after the tour?
 * Pure, exported for tests — the guarantee: the tour may NEVER destroy
 * measurements that existed before it started. Only the user's own Reset
 * all mid-tour changes that (they erased everything on purpose and the
 * tour does not second-guess it by resurrecting data).
 *
 * @param {{ seriesRows: Array, autoPoints: Array, metroBpm: number, pedalBehavior: string }|null} snapshot
 * @param {boolean} userResetDuringTour
 * @returns {'restore'|'discard'}
 */
export function planRestore(snapshot, userResetDuringTour) {
  if (!snapshot) return 'discard';
  return userResetDuringTour ? 'discard' : 'restore';
}

/**
 * The whole tour script — pure so it is testable and so the chapter
 * table above can be verified against it. Texts embed the user's REAL
 * key bindings and settings (taken live at tour start, never hardcoded
 * thresholds: a user with a 5 s series timeout reads "5 seconds").
 *
 * @param {{
 *   tapKey?: string, contextKey?: string,
 *   greenBpm?: number, yellowBpm?: number, timeoutSeconds?: number,
 * }} [opt]
 */
export function buildTourSteps({
  tapKey = '↓',
  contextKey = '↑',
  greenBpm = 2,
  yellowBpm = 5,
  timeoutSeconds = 3,
} = {}) {
  return [
    /* ---- Chapter 1 · Tap -------------------------------------------------- */
    {
      id: 'tap-first',
      chapter: 'tap',
      element: '#tap-zone',
      side: 'bottom',
      title: 'Chapter 1 · Tap: measure and compare',
      description:
        `Tap here in time with the music. You can also use your right pedal ` +
        `(${tapKey}) or the key you chose in Settings. Try at least four ` +
        `taps — the guide continues on its own.`,
      gate: 'tap4',
    },
    {
      chapter: 'tap',
      element: '#bpm',
      side: 'bottom',
      title: 'The live tempo',
      description:
        'The big number is your estimated BPM. The more evenly you tap, the ' +
        'steadier the estimate becomes — a first read is already shown from ' +
        'the second tap on.',
    },
    {
      chapter: 'tap',
      element: '#deviation',
      side: 'bottom',
      title: 'How even is your tapping?',
      description:
        `From the second series on, this line — and the whole background — ` +
        `shows how close you sing to the reference: ` +
        `green within ±${greenBpm} BPM, yellow within ±${yellowBpm} BPM, red beyond.`,
    },
    {
      id: 'series-lock',
      chapter: 'tap',
      element: '#status',
      side: 'top',
      title: 'End a series',
      description:
        `Stop tapping for ${timeoutSeconds} seconds (of silence — the ` +
        `timeout in Settings). The measurement then ends and is saved as ` +
        `its own series. Try it now — the guide continues when it locks.`,
      gate: 'locked1',
    },
    {
      chapter: 'tap',
      element: '#series-list',
      side: 'top',
      title: 'The history list',
      description:
        'Every measurement is saved in the list, newest on top, with its ' +
        'deviation from the reference.',
    },
    {
      chapter: 'tap',
      element: '#graph',
      side: 'top',
      title: 'The graph',
      description:
        'The graph shows how the tempo develops across series and makes ' +
        'variations easy to spot. Tap it (or ⤢ Enlarge) for a bigger view — ' +
        '✕ or Esc closes it again.',
    },
    {
      id: 'series-two',
      chapter: 'tap',
      element: '#tap-zone',
      side: 'bottom',
      title: 'Two measurements — compare them',
      description:
        'Tap again to make a NEW measurement. Your earlier series stays in ' +
        'the list, so you can compare the results. Make a second series ' +
        'when you are ready — the guide continues when it locks.',
      gate: 'series2',
    },
    {
      id: 'reset-all',
      chapter: 'tap',
      element: '#reset-button',
      side: 'bottom',
      title: 'Reset all',
      description:
        `Want to start completely fresh? Reset all clears the measurements ` +
        `and resets the app. Your context key (${contextKey}, left pedal) ` +
        `does the same full reset in this view. Try it — or press Next and ` +
        `keep your data.`,
      gate: 'triedReset',
    },

    /* ---- Chapter 2 · Auto (mic) ------------------------------------------- */
    {
      id: 'auto-start',
      chapter: 'auto',
      element: '#auto-toggle',
      side: 'bottom',
      title: 'Chapter 2 · Auto (mic)',
      description:
        'Auto listens to the music through the microphone and tries to find ' +
        'the tempo by itself. Press the button to try — the microphone only ' +
        'starts when YOU press. Denying permission is fine: you can always ' +
        'continue with Next.',
      gate: 'autoOn',
    },
    {
      chapter: 'auto',
      element: '#auto-chip',
      side: 'bottom',
      title: 'Reading the result',
      description:
        'Auto shows the tempo the analysis considers most likely (the big ' +
        'number). This chip shows how the measurement is doing — the more ' +
        'analyses agree, the more reliable the result. No music playing ' +
        'right now? Just press Next.',
      gate: 'autoReading',
    },
    {
      chapter: 'auto',
      element: '#tap-zone',
      side: 'bottom',
      title: 'Help Auto by tapping',
      description:
        'Sometimes Auto locks onto the double or half tempo. If Auto hears ' +
        '120 BPM but you feel 60: tap the tempo you hear — Auto switches to ' +
        'your reading (the label shows "½ via tap"). Try it while Auto is ' +
        'running, or just continue.',
      gate: 'steerTap',
    },
    {
      id: 'pedal-roles',
      chapter: 'auto',
      element: '#pedal-indicator',
      side: 'bottom',
      title: 'The pedal\u2019s two roles',
      description:
        `Your right pedal (${tapKey}) can tap tempo — or start and stop ` +
        `Auto. Press this chip to switch between the two; the role saves ` +
        `immediately. Try flipping it. Afterwards the guide puts your ` +
        `previous role back — unless you keep the change below.`,
      gate: null,
      customButton: { id: 'keep-pedal', label: 'Keep this change', kind: 'primary' },
    },

    /* ---- Chapter 3 · The metronome ---------------------------------------- */
    {
      id: 'nav-metro',
      chapter: 'metronome',
      element: '.mode-tabs',
      side: 'bottom',
      title: 'Chapter 3 · The metronome',
      description:
        'Swipe to the metronome, or use your previous/next-view keys. The ' +
        'tempo you measured follows along. Try to get there yourself — the ' +
        'guide continues when you arrive.',
      gate: 'inMetro',
      requireView: 'metronome',
      /* The user's task here IS the navigation — never warp them there. */
      warpOnEntry: false,
    },
    {
      chapter: 'metronome',
      element: '#metro-bpm-input',
      side: 'top',
      title: 'Set an exact tempo',
      description:
        'Type an exact tempo here, or use − and + for one-BPM steps ' +
        '(hold them to slide). The metronome loads the reference tempo you ' +
        'measured — 120 BPM until anything else exists.',
    },
    {
      chapter: 'metronome',
      element: '#metro-tapfield',
      side: 'top',
      title: 'Or tap a tempo',
      description:
        `You can also tap a new tempo right here, from the third tap on — ` +
        `the tap key (${tapKey}) counts too. The click follows live.`,
    },
    {
      id: 'metro-start',
      chapter: 'metronome',
      element: '#metro-play',
      side: 'top',
      title: 'Start the click',
      description:
        'Start the metronome to play with an even tempo. The left pedal ' +
        `(${contextKey}) starts it too. Try it — sound on!`,
      gate: 'metroOn',
      requireView: 'metronome',
    },
    {
      id: 'metro-stop-retap',
      chapter: 'metronome',
      element: '#metro-tapfield',
      side: 'top',
      title: 'Stop → tap → start',
      description:
        `While it plays: the right pedal (${tapKey}) stops the metronome — ` +
        `and that same press becomes tap 1 of a NEW measurement. Keep ` +
        `tapping the new tempo, then start the click again with the left ` +
        `pedal (${contextKey}). The workflow you will use on stage — try ` +
        `the whole loop.`,
      gate: 'metroStopRetap',
      requireView: 'metronome',
    },

    /* ---- Chapter 4 · Back to Tap ------------------------------------------- */
    {
      id: 'nav-back',
      chapter: 'reference',
      element: '.mode-tabs',
      side: 'bottom',
      title: 'Chapter 4 · Back to Tap, with the reference',
      description:
        'Stop the metronome and go back to Tap (swipe right, or the Tap ' +
        `tab). The metronome's tempo follows along as the REFERENCE — tap ` +
        `again and you measure how much the tempo drifted while you played. ` +
        `Try it: return to Tap now.`,
      gate: 'backToTapRef',
    },

    /* ---- The final bubble (no highlight, centered by Driver.js) ------------ */
    {
      chapter: null,
      element: undefined,
      side: undefined,
      title: 'You\u2019re ready! \u{1F389}',
      description:
        'You can now measure the tempo by tapping or automatically, compare ' +
        'measurements, and use the metronome while you play. The guide ' +
        'restores any measurements and settings it borrowed.',
    },
  ];
}

/* -------------------------------------------------------------------- *
 * The driver factory — the impure half: DOM, driver.js, timers, the
 * app controller. Its pure data lives above.
 * -------------------------------------------------------------------- */

/** The interactive-step gate table. `on` names the notify() event that
    satisfies a step (never a bare timer); `when` re-checks LIVE app
    state so a step never advances on stale events; on-step-entry the
    gate is also evaluated when `alsoOnEntry` asks for it (e.g. the user
    arrived in metronome view before the step did). */
function createGates(controller) {
  return {
    tap4: {
      on: 'tap',
      alsoOnEntry: false,
      delayMs: 800,
      when: (flow) =>
        flow.taps >= 4 && controller.getEngineState().liveBpm != null,
    },
    locked1: {
      on: 'series-locked',
      alsoOnEntry: false,
      delayMs: 900,
      when: () => true,
    },
    series2: {
      on: 'series-locked',
      alsoOnEntry: false,
      delayMs: 900,
      when: (flow) =>
        controller.getEngineState().series.length >= flow.seriesAtStart + 2,
    },
    triedReset: {
      on: 'reset',
      alsoOnEntry: false,
      delayMs: 700,
      when: () => true,
    },
    autoOn: {
      on: 'auto',
      alsoOnEntry: false,
      delayMs: 1200,
      when: (flow) => flow.autoRunning || controller.getAutoSnapshot().running,
    },
    autoReading: {
      on: 'auto-reading',
      alsoOnEntry: false,
      delayMs: 1000,
      when: () => true,
    },
    steerTap: {
      on: 'tap',
      alsoOnEntry: false,
      delayMs: 800,
      when: () => controller.getAutoSnapshot().running,
    },
    inMetro: {
      on: 'mode',
      alsoOnEntry: true,
      delayMs: 600,
      when: () => controller.getCurrentMode() === 'metronome',
    },
    metroOn: {
      on: 'metro-start',
      alsoOnEntry: true,
      delayMs: 800,
      when: (flow) => flow.metroPlayed || controller.isMetronomePlaying(),
    },
    metroStopRetap: {
      on: 'metro-stop',
      alsoOnEntry: true,
      delayMs: 800,
      when: (flow) => flow.metroPlayed && !controller.isMetronomePlaying(),
    },
    backToTapRef: {
      on: 'mode',
      alsoOnEntry: false,
      delayMs: 800,
      when: () => {
        const state = controller.getEngineState();
        return (
          controller.getCurrentMode() === 'tap' &&
          state.referenceBpm != null &&
          !controller.isMetronomePlaying()
        );
      },
    },
  };
}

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
  const gates = createGates(controller);

  /* ---------- lifecycle state ---------- */
  let driverObj = null; // the Driver.js instance while a tour runs
  let activeIndex = -1; // which tour step the driver is showing
  let session = null; // { snapshot } for the CURRENT tour session
  let finished = false; // cleanup already ran (idempotence guard)
  let turningDown = false; // destroy() is ours — driver hooks stay quiet
  let starting = false; // a startTour is in flight — no double instance
  let advanceTimer = null; // the ONLY scheduled advance (one at a time)
  let advanceForIndex = null;
  const timers = new Set(); // every timer onboarding owns, for cleanup
  let popoverGuards = null; // { focusin, click } — blur handlers while active

  const flow = {
    taps: 0,
    seriesAtStart: 0,
    userReset: false,
    autoRunning: false,
    metroPlayed: false,
    keepPedalChange: false,
  };

  /** The step definitions of the RUNNING tour (set at start; the gates
      and popover decorations read it). */
  let tourSteps = [];

  function resetFlow() {
    flow.taps = 0;
    flow.seriesAtStart = controller.getEngineState().series.length;
    flow.userReset = false;
    flow.autoRunning = controller.getAutoSnapshot().running;
    flow.metroPlayed = false;
    flow.keepPedalChange = false;
  }

  /** Run `fn` after `delayMs`; the handle is registered so cleanup can
      stop EVERY pending callback (§11: no tour timer survives a quit). */
  function later(fn, delayMs) {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, delayMs);
    timers.add(id);
    return id;
  }

  function clearAllTimers() {
    if (advanceTimer !== null) clearTimeout(advanceTimer);
    for (const id of timers) clearTimeout(id);
    timers.clear();
    advanceTimer = null;
    advanceForIndex = null;
  }

  /* ---------- welcome dialog (first start) ---------- */

  function welcome() {
    return document.getElementById('welcome-dialog');
  }

  function openWelcome() {
    welcome()?.showModal();
  }

  function maybeShowWelcomeAtStartup() {
    if (shouldAutoShowOnboarding(loadOnboardingState())) openWelcome();
  }

  function closeWelcome() {
    const dialog = welcome();
    if (dialog?.open) dialog.close();
  }

  function wireWelcomeOnce() {
    const dialog = welcome();
    if (!dialog) return;
    document
      .getElementById('welcome-start')
      ?.addEventListener('click', () => {
        closeWelcome();
        startTour({ fromStep: 0 });
      });
    document.getElementById('welcome-later')?.addEventListener('click', () => {
      // "Not now": NOTHING is persisted — the dialog returns next start.
      closeWelcome();
    });
    document.getElementById('welcome-never')?.addEventListener('click', () => {
      const state = loadOnboardingState();
      saveOnboardingState({ ...state, optedOut: true });
      closeWelcome();
    });
    // Esc / backdrop cancel close the dialog natively — the same as
    // "Not now": nothing is persisted, the dialog returns next start.
  }

  /* ---------- Settings → Help & Introduction ---------- */

  function wireHelpSectionOnce() {
    const byChapter = (chapterId) => {
      const chapter = ONBOARDING_CHAPTERS.find((c) => c.id === chapterId);
      if (!chapter) return;
      closeWelcome();
      controller.closeSettingsDialogIfOpen();
      startTour({ fromStep: chapter.startStep });
    };
    const bind = (id, chapterId) => {
      document.getElementById(id)?.addEventListener('click', () => byChapter(chapterId));
    };
    bind('help-full', 'tap'); // the full tour == starting at chapter 1
    bind('help-tap', 'tap');
    bind('help-auto', 'auto');
    bind('help-metro', 'metronome');
    bind('help-reference', 'reference');

    // "Show automatically at next start" — checked iff the welcome dialog
    // would auto-show. Toggling it on re-activates the introduction after a
    // previous "Don't show again" (clears both flags); off records optOut
    // and keeps any completed flag (both means: never auto-show).
    const checkbox = document.getElementById('help-auto-show');
    if (checkbox) {
      checkbox.addEventListener('change', () => {
        const state = loadOnboardingState();
        if (checkbox.checked) {
          saveOnboardingState({ completed: false, optedOut: false });
        } else {
          saveOnboardingState({ ...state, optedOut: true });
        }
      });
    }
  }

  /** Sync the Help checkbox with the stored state (main.js calls this on
      every settings-dialog open). Kept separate from wiring so the row
      can never drift from the storage while the user dives for it. */
  function refreshHelpSection() {
    const checkbox = document.getElementById('help-auto-show');
    if (checkbox) checkbox.checked = shouldAutoShowOnboarding(loadOnboardingState());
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
            link.addEventListener('error', () => reject(new Error('driver css failed')), { once: true });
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

  /* ---------- progression ---------- */

  function clearAdvance() {
    if (advanceTimer !== null) {
      clearTimeout(advanceTimer);
      advanceTimer = null;
      advanceForIndex = null;
    }
  }

  function scheduleAdvance(delayMs) {
    clearAdvance();
    advanceForIndex = driverObj?.getActiveIndex();
    advanceTimer = later(() => {
      advanceTimer = null;
      if (!driverObj || !driverObj.isActive()) return;
      if (driverObj.getActiveIndex() !== advanceForIndex) return;
      driverObj.moveNext();
    }, delayMs);
  }
  function evaluateGate(step, event) {
    if (!step?.gate) return;
    const gate = gates[step.gate];
    if (!gate) return;
    if (event && event.type !== gate.on) return;
    if (!gate.when(flow)) return;
    scheduleAdvance(gate.delayMs);
  }

  /**
   * main.js feeds the app's EXISTING events here. On top of the step
   * gates, some events update counters/preconditions that later gates
   * need — they are recorded even when no gate consumes them right now
   * (so arriving early still counts, e.g. a reset before step 6).
   */
  function notify(event) {
    if (!driverObj || !driverObj.isActive()) return;

    switch (event.type) {
      case 'tap':
        flow.taps += 1;
        break;
      case 'reset':
        flow.userReset = true;
        break;
      case 'auto':
        flow.autoRunning = controller.getAutoSnapshot().running;
        break;
      case 'metro-start':
        flow.metroPlayed = true;
        break;
      case 'mode':
        // The view change may hide the highlighted element (the other
        // mode's DOM vanishes) — make driver re-verify and re-position.
        // Deferred to a microtask: setMode can run INSIDE a driver hook
        // (the view warp in handleStepEntered), and a refresh mid-hook
        // would be re-entrant into driver internals.
        queueMicrotask(() => {
          if (driverObj?.isActive()) driverObj.refresh();
        });
        break;
      case 'auto-error':
      case 'series-locked':
      case 'metro-stop':
      case 'auto-reading':
      case 'pedal':
        /* no flow bookkeeping needed; the gates read live state */
        break;
      default:
        break;
    }

    const step = tourSteps[driverObj.getActiveIndex()];
    if (event) evaluateGate(step, event);
  }

  /* ---------- per-step lifecycle: enters, exits, popover extras ---------- */

  /** onPopoverRender: attach the custom buttons. Children are created,
      never innerHTML (app rule). Every handler blurs its button right
      away — a focused button would make isFormTarget() in main.js
      swallow the pedal arrows. */
  function decoratePopover(step, popover) {
    popover.footerButtons.replaceChildren();

    if (step.customButton?.id === 'keep-pedal') {
      const keep = document.createElement('button');
      keep.className = 'tt-tour-btn tt-tour-btn-primary';
      keep.type = 'button';
      keep.textContent = step.customButton.label;
      keep.addEventListener('click', () => {
        keep.blur();
        flow.keepPedalChange = true;
        driverObj.moveNext();
      });
      popover.footerButtons.appendChild(keep);
    }

    const nextChapter = chapterStartAfter(tourSteps[activeIndex]?.chapter);
    if (nextChapter != null && activeIndex < tourSteps.length - 1) {
      const skip = document.createElement('button');
      skip.className = 'tt-tour-btn';
      skip.type = 'button';
      skip.textContent = 'Skip chapter';
      skip.addEventListener('click', () => {
        skip.blur();
        clearAdvance();
        driverObj.moveTo(nextChapter);
      });
      popover.footerButtons.appendChild(skip);
    }

    if (isFinalStep(step)) {
      const again = document.createElement('button');
      again.className = 'tt-tour-btn';
      again.type = 'button';
      again.textContent = 'Show the introduction again';
      again.addEventListener('click', () => {
        again.blur();
        clearAdvance();
        driverObj.moveTo(0);
      });
      const done = document.createElement('button');
      done.className = 'tt-tour-btn tt-tour-btn-primary';
      done.type = 'button';
      done.textContent = 'Start using TapTempo';
      done.addEventListener('click', () => {
        done.blur();
        finishTour({ completed: true });
      });
      popover.footerButtons.append(again, done);
    }
  }

  const isFinalStep = (step) => !step.chapter && step.element === undefined;

  /** index of the first step of the NEXT chapter, or null on the last. */
  function chapterStartAfter(chapterId) {
    if (chapterId == null) return null;
    const idx = ONBOARDING_CHAPTERS.findIndex((c) => c.id === chapterId);
    if (idx === -1 || idx + 1 >= ONBOARDING_CHAPTERS.length) return null;
    return ONBOARDING_CHAPTERS[idx + 1].startStep;
  }

  /** Leaving the pedal step = leaving chapter 2: put the user's previous
      pedal role back (unless they kept it) and release the mic (spec:
      Auto is stopped and the microphone released before the chapter
      ends). Also runs on cleanup, whatever happened meanwhile. */
  function onLeaveStep(index) {
    if (tourSteps[index]?.id === 'pedal-roles') {
      if (!flow.keepPedalChange) {
        const original = session?.snapshot.pedalBehavior;
        if (original != null && controller.getPedalBehavior() !== original) {
          controller.setPedalBehavior(original);
        }
      }
      if (controller.getAutoSnapshot().running) controller.stopAuto();
    }
  }

  function handleStepEntered(index) {
    if (activeIndex >= 0 && activeIndex !== index) onLeaveStep(activeIndex);
    activeIndex = index;
    clearAdvance(); // every step starts quiet; gates re-arm it

    const step = tourSteps[index];
    if (!step) return;

    // If the user is in the wrong view for a teaching step, bring the
    // view over silently (a pure navigation — it must never start or
    // stop anything). Steps that DEMONSTRATE navigation are exempt:
    // warping the user would defeat the exercise.
    if (step.requireView && step.warpOnEntry !== false) {
      if (controller.getCurrentMode() !== step.requireView) {
        controller.goToView(step.requireView);
      }
    }

    if (step.gate && gates[step.gate]?.alsoOnEntry) evaluateGate(step, null);
  }

  /* ---------- final cleanup — idempotent, always safe ---------- */

  function finishTour({ completed = false } = {}) {
    if (finished) return;
    finished = true;
    turningDown = true;

    clearAllTimers();

    if (activeIndex >= 0) onLeaveStep(activeIndex); // chapter-end duties

    detachDriver(); // destroy the driver instance + document blur guards

    // §8 Avslutning: stop active auto (mic release), stop the metronome.
    if (controller.getAutoSnapshot().running) controller.stopAuto();
    controller.stopMetronomeIfPlaying();

    // Put the user's pedal role back if the tour borrowed it.
    const originalPedal = session?.snapshot.pedalBehavior;
    if (
      !flow.keepPedalChange &&
      originalPedal != null &&
      controller.getPedalBehavior() !== originalPedal
    ) {
      controller.setPedalBehavior(originalPedal);
    }

    // Data isolation: restore what existed before the tour — except when
    // the user's own Reset all during the tour already cleared the slate.
    const snapshot = session?.snapshot ?? null;
    if (planRestore(snapshot, flow.userReset) === 'restore') {
      controller.restoreSnapshot(snapshot);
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
    if (popoverGuards) {
      document.removeEventListener('focusin', popoverGuards.focusin, true);
      document.removeEventListener('click', popoverGuards.click, true);
      popoverGuards = null;
    }
  }

  function attachPopoverGuards() {
    // When the popover shows buttons, clicking Next/Back leaves one of
    // them FOCUSED — and a focused button makes isFormTarget() eat the
    // pedal arrows in main.js. Blur anything inside the popover the
    // moment it takes focus (pointer-only tour controls, same trade the
    // app makes for every other button — documented).
    popoverGuards = {
      focusin: (event) => {
        event.target?.closest?.('.driver-popover button')?.blur();
      },
      click: (event) => {
        const btn = event.target?.closest?.('.driver-popover button');
        if (btn) queueMicrotask(() => btn.blur());
      },
    };
    document.addEventListener('focusin', popoverGuards.focusin, true);
    document.addEventListener('click', popoverGuards.click, true);
  }

  async function startTour({ fromStep = 0 } = {}) {
    if (starting) return; // one start at a time; a second press just waits
    starting = true;
    try {
      const target = Math.max(0, Math.min(fromStep, buildTourSteps().length - 1));

      // A running tour re-started from Settings: chapter-end duties for
      // wherever it was parked, then rebuild. The SESSION snapshot is kept
      // (everything since the first start is guide data and dies at
      // cleanup; the user's original data is what must survive it). The
      // whole teardown sits under turningDown so the old driver's
      // onDestroyed hook cannot trigger a mid-restart finishTour.
      if (driverObj) {
        turningDown = true;
        if (activeIndex >= 0) onLeaveStep(activeIndex);
        clearAllTimers();
        detachDriver();
        activeIndex = -1;
        turningDown = false;
      }

      const driver = await ensureDriverAssets(); // dynamic, pinned, retryable
      if (!session) {
        session = { snapshot: controller.getSnapshot() };
        resetFlow();
      }
      finished = false;

      const defs = buildTourSteps({
        tapKey: controller.keyLabel('tapStop') ?? '↓',
        contextKey: controller.keyLabel('contextAction') ?? '↑',
        greenBpm: controller.getThresholds().green,
        yellowBpm: controller.getThresholds().yellow,
        timeoutSeconds: controller.getTimeoutSeconds(),
      });
      tourSteps = defs;

      // Stage the app for teaching: chrome back, dialogs closed, and
      // start in the chapter's view (a pure navigation — it must never
      // start or stop the metronome).
      controller.exitImmersiveIfActive();
      controller.closeSettingsDialogIfOpen();
      closeWelcome();
      const firstMetroStep = defs.findIndex((d) => d.chapter === 'metronome');
      if (target < firstMetroStep) {
        controller.goToView('tap');
      } else {
        controller.goToView('metronome');
      }

      const driverSteps = defs.map((def) => ({
        element: def.element,
        popover: {
          title: def.title,
          description: def.description,
          side: def.side,
          align: def.align ?? 'center',
          showButtons: isFinalStep(def) ? ['close'] : ['next', 'previous', 'close'],
        },
        disableActiveInteraction: false, // the tour never blocks real use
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
            decoratePopover(defs[index], popover);
          }
        },
        onDestroyed: () => {
          // ✕, Escape-through-driver or any teardown we did not start:
          // quiet cleanup, no completion mark. Our own destroy runs with
          // turningDown=true and is a no-op here (finishTour guards).
          if (turningDown) return;
          finishTour({ completed: false });
        },
      });

      driverObj.drive(target);
    } catch {
      // Anything here means the tour could not start (offline CDN, blocked
      // import…): a notice tells the user why the tour did not open, the
      // app itself is unaffected.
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
    refreshHelpSection,
    finishTour,
  };
}
