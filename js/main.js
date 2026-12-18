/**
 * Entry point: wires input events → tempo engine → UI rendering.
 * All the app's side effects live here — listeners, lock timer, pulse
 * animation loop, graph dialog, immersive mode (CSS class toggling +
 * native Fullscreen API lifecycles), wake lock, settings dialog — so the
 * modules it imports stay testable and reusable.
 *
 * Timing rule for the whole app: everything goes through `eventClockMs` /
 * `nowMs`, i.e. the monotonic performance.now() clock. Date.now() is never
 * used — wall-clock jumps would corrupt the interval math.
 */

import { createTempoEngine } from './tempo.js';
import { loadSettings, saveSettings, parseSettings, DEFAULT_SETTINGS } from './settings.js';
import { initUi } from './ui.js';
import { createWakeLock } from './wakelock.js';

const settings = loadSettings();
const engine = createTempoEngine(settings);
const ui = initUi();

const els = {
  tapZone: document.getElementById('tap-zone'),
  resetButton: document.getElementById('reset-button'),
  settingsButton: document.getElementById('settings-button'),
  settingsDialog: document.getElementById('settings-dialog'),
  form: document.getElementById('settings-form'),
  green: document.getElementById('setting-green'),
  yellow: document.getElementById('setting-yellow'),
  timeout: document.getElementById('setting-timeout'),
  defaults: document.getElementById('settings-defaults'),
  cancel: document.getElementById('settings-cancel'),
  graph: document.getElementById('graph'),
  graphDialog: document.getElementById('graph-dialog'),
  graphExpand: document.getElementById('graph-expand'),
  graphClose: document.getElementById('graph-close'),
  immersiveToggle: document.getElementById('immersive-toggle'),
  immersiveExit: document.getElementById('immersive-exit'),
};

// Latest engine snapshot, kept for redraws that happen without a
// tempo/interaction event (window resize, rotation, dvh changes).
let lastState = engine.getState();

function nowMs() {
  return performance.now();
}

/**
 * Best timestamp for a DOM event, in performance.now() units.
 *
 * WHY the check: modern browsers give `event.timeStamp` on the same
 * monotonic clock as performance.now() (what we want), but some older
 * engines report milliseconds since the Unix epoch (~1e12) — those would
 * poison the interval math, so we fall back to performance.now().
 * Page-load-relative values are small; epoch values are astronomically
 * larger; the +50 tolerance absorbs trivial clock jitter.
 */
function eventClockMs(event) {
  const ts = event.timeStamp;
  if (typeof ts === 'number' && Number.isFinite(ts) && ts >= 0 && ts <= performance.now() + 50) {
    return ts;
  }
  return performance.now();
}

function renderAll() {
  lastState = engine.getState();
  ui.render(lastState, settings);
}

function handleTap(now) {
  engine.tap(now);
  renderAll();
  // A first live BPM exists from the second tap on — until then there is
  // nothing provisional to animate.
  if (lastState.liveBpm != null) ensurePulseLoop();
}

function handleReset() {
  engine.reset();
  renderAll();
}

/* ---------- Input: taps ---------- */

// NOTE: the tap handler is attached to the tap zone ONLY. The graph, its
// Enlarge button and the close button all live OUTSIDE it (history section
// and dialogs), so interacting with them can never register as a tap.
els.tapZone.addEventListener('pointerdown', (event) => {
  // One handler covers mouse, touch and pen. isPrimary filters out
  // multi-finger accidents (second finger = phantom tap).
  if (!event.isPrimary) return;
  // preventDefault stops double-tap zoom / scrolling from eating our tap.
  event.preventDefault();
  handleTap(eventClockMs(event));
});

/* ---------- Input: keyboard (incl. AirTurn pedal = arrow keys) ---------- */

/**
 * True when the key should be ignored because it is meant for a form
 * control (e.g. arrows inside the Settings number inputs must not tap).
 * The enlarged-graph dialog is NOT treated this way: its focus delegate is
 * the dialog element itself, so pedal arrows keep working there.
 */
function isFormTarget(event) {
  const el = event.target;
  return el instanceof Element && el.closest('input, select, textarea, button');
}

document.addEventListener('keydown', (event) => {
  if (event.repeat) return; // holding a key/pedal must auto-repeat
  // Settings owns the keyboard while open: arrows adjust its number inputs.
  // The enlarged graph deliberately does NOT own them — pedal users read
  // the big graph and keep tapping (→) / resetting (←).
  if (els.settingsDialog.open) return;
  if (isFormTarget(event)) return;

  // Escape leaves immersive mode (a no-op when not immersed). Native
  // dialog closing already happened above via the settingsDialog guard.
  if (event.code === 'Escape') {
    exitImmersive();
    return;
  }

  if (event.code === 'ArrowRight') {
    event.preventDefault(); // stop the page from scrolling horizontally
    handleTap(eventClockMs(event));
  } else if (event.code === 'ArrowLeft') {
    event.preventDefault();
    handleReset();
  }
});

/* ---------- Series timeout: lock even when the user simply stops ---------- */
/* Polling every 200 ms (instead of arming a timer on each tap) keeps the
   logic trivial and robust — worst case the series locks 200 ms late,
   which nobody can perceive on a 3 s timeout. */
setInterval(() => {
  if (engine.tick(nowMs())) renderAll();
}, 200);

/* ---------- Provisional-point pulse ----------
   While a series is in progress, its point on the graph pulses. Only the
   canvases are redrawn here (cheap) — the DOM list/text is NOT touched at
   60 fps. The loop is self-stopping: at rest, zero frames are animated. */
let pulseRafId = null;

function pulseLoop() {
  const state = engine.getState();
  ui.drawGraphs(state, settings, nowMs());
  if (state.phase === 'tapping') {
    pulseRafId = requestAnimationFrame(pulseLoop);
  } else {
    pulseRafId = null;
    renderAll(); // one final repaint: the point turned solid on lock
  }
}

function ensurePulseLoop() {
  if (pulseRafId === null) pulseRafId = requestAnimationFrame(pulseLoop);
}

/* ---------- Enlarged graph ----------
   A modal <dialog>, NOT the Fullscreen API: iPhone Safari has no element
   fullscreen, and dialogs give us backdrop, Escape handling and z-order
   on every supported browser. */

function openGraph() {
  // Blur first so that focus can never land back on a button after close
  // (isFormTarget would swallow pedal arrows).
  els.graphExpand.blur();
  els.graphDialog.showModal();
  // Focus the DIALOG, not the ✕ button (browsers auto-focus the first
  // focusable element on showModal): then arrow keys keep tapping and
  // resetting while the enlarged graph is open — per spec.
  els.graphDialog.focus();
  renderAll(); // first paint of the big canvas at its final size
}

els.graphExpand.addEventListener('click', openGraph);

// Tapping/clicking the (small) graph also opens the enlarged view. It lives
// outside the tap zone, so this is never registered as a tempo tap.
els.graph.addEventListener('click', openGraph);

// Keyboard parity for the focusable canvas (role="button").
els.graph.addEventListener('keydown', (event) => {
  if (event.code === 'Enter' || event.code === 'Space') {
    event.preventDefault();
    openGraph();
  }
});

els.graphClose.addEventListener('click', () => {
  els.graphClose.blur();
  els.graphDialog.close();
});

// Native close paths (Escape key, .close() from backdrop click) land here:
// clear any focus left inside so pedal keys are never swallowed afterwards.
els.graphDialog.addEventListener('close', () => {
  const active = document.activeElement;
  if (active instanceof HTMLElement && els.graphDialog.contains(active)) active.blur();
});

// A click that lands on the backdrop itself (not the canvas/button) also
// closes — X and Escape remain the primary, discoverable ways.
els.graphDialog.addEventListener('click', (event) => {
  if (event.target === els.graphDialog) els.graphDialog.close();
});

/* ---------- Immersive (full-screen) mode ----------
   TWO layers:
   1. CSS mode (body.immersive): hides the APP chrome (header/history) so
      the tap zone takes the full height. Works on every device.
   2. NATIVE Fullscreen API where the platform has it (Android Chrome,
      desktop browsers, iPadOS 16.4+ Safari): additionally hides the
      BROWSER chrome (URL bar etc.) — the "real" fullscreen.
      iPhone Safari has NO fullscreen API at all; Apple only allows
      chromeless web apps once installed via "Add to Home Screen" (the
      manifest + apple-* metas cover that), so there the CSS layer still
      applies, exactly like before.
   Triggers: the ⛶ header button toggles both layers; a phone turned to
   landscape auto-engages the CSS layer only (a media query — browsers
   forbid requestFullscreen() without a user gesture). */

const landscapePhone = window.matchMedia('(orientation: landscape) and (max-height: 480px)');
const rootElement = document.documentElement;

const nativeFsElement = () =>
  document.fullscreenElement ?? document.webkitFullscreenElement ?? null;

const requestNativeFs = () => {
  const request = rootElement.requestFullscreen?.() ?? rootElement.webkitRequestFullscreen?.();
  // Rejections (no gesture, unsupported, already requested): fail silently
  // and stay with the CSS layer — the button must never appear broken.
  if (request && typeof request.catch === 'function') request.catch(() => {});
};

const exitNativeFs = () => {
  const exit = document.exitFullscreen?.() ?? document.webkitExitFullscreen?.();
  if (exit && typeof exit.catch === 'function') exit.catch(() => {});
};

function exitImmersive() {
  document.body.classList.remove('immersive');
  if (nativeFsElement()) exitNativeFs();
  // While auto-immersed (phone landscape), exiting must also opt out of
  // the automatic part for this session — otherwise the chrome would pop
  // straight back on the very next frame.
  if (landscapePhone.matches) document.body.classList.add('chrome-in-landscape');
}

function toggleImmersive() {
  if (document.body.classList.contains('immersive') || nativeFsElement()) {
    exitImmersive();
  } else {
    document.body.classList.add('immersive');
    requestNativeFs();
  }
}

function handleNativeFsChange() {
  // System-level exit (hardware Esc, Android back gesture, browser UI):
  // never leave the app half-dressed — drop the CSS layer too when the
  // browser chrome comes back.
  if (!nativeFsElement()) document.body.classList.remove('immersive');
}
document.addEventListener('fullscreenchange', handleNativeFsChange);
document.addEventListener('webkitfullscreenchange', handleNativeFsChange);

els.immersiveToggle.addEventListener('click', () => {
  toggleImmersive();
  els.immersiveToggle.blur();
});

els.immersiveExit.addEventListener('click', () => {
  exitImmersive();
  els.immersiveExit.blur();
});

/* ---------- Buttons ---------- */

els.resetButton.addEventListener('click', () => {
  handleReset();
  // Drop focus so pedal arrow keys are never swallowed by isFormTarget().
  els.resetButton.blur();
});

/* ---------- Settings dialog ---------- */

function openSettings() {
  els.green.value = String(settings.greenThreshold);
  els.yellow.value = String(settings.yellowThreshold);
  // Stored in ms, shown in seconds: it is "3 seconds" to a musician.
  els.timeout.value = String(settings.timeoutMs / 1000);
  els.settingsDialog.showModal();
}

function saveFromInputsAndClose() {
  // Route through parseSettings: clamps out-of-range input, fixes
  // green > yellow, and guarantees the stored + in-memory values match.
  const next = parseSettings({
    greenThreshold: Number(els.green.value),
    yellowThreshold: Number(els.yellow.value),
    timeoutMs: Math.round(Number(els.timeout.value) * 1000),
  });
  settings.greenThreshold = next.greenThreshold;
  settings.yellowThreshold = next.yellowThreshold;
  settings.timeoutMs = next.timeoutMs;
  saveSettings(settings);
  engine.applySettings(settings);
  renderAll();
  els.settingsDialog.close();
}

els.settingsButton.addEventListener('click', () => {
  openSettings();
  els.settingsButton.blur();
});

els.form.addEventListener('submit', (event) => {
  event.preventDefault();
  saveFromInputsAndClose();
});

els.cancel.addEventListener('click', () => {
  els.settingsDialog.close();
});

// Fill the form with defaults; nothing is persisted until Save is pressed.
els.defaults.addEventListener('click', () => {
  els.green.value = String(DEFAULT_SETTINGS.greenThreshold);
  els.yellow.value = String(DEFAULT_SETTINGS.yellowThreshold);
  els.timeout.value = String(DEFAULT_SETTINGS.timeoutMs / 1000);
});

/* ---------- Crisp canvases on resize / rotation ----------
   drawGraph re-sizes its backing store from clientWidth/Height on every
   draw, so a plain redraw is all a layout change needs. Observing the
   canvases catches rotation, iPad split view and the collapsing mobile
   address bar (dvh). */
const resizeObserver = new ResizeObserver(() => {
  ui.drawGraphs(lastState, settings, 0);
});
resizeObserver.observe(els.graph);
resizeObserver.observe(ui.canvases.large);

/* ---------- Extras ---------- */

createWakeLock();

// First paint (also re-renders after any settings change).
renderAll();
