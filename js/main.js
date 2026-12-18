/**
 * Entry point: wires input events → engines → UI rendering.
 * All the app's side effects live here — listeners, lock timer, pulse
 * animation loop, graph dialog, immersive mode (CSS class toggling +
 * native Fullscreen API lifecycles), metronome mode wiring (audio start,
 * beat visuals, long-press buttons), wake lock, settings dialog — so the
 * modules it imports stay testable and reusable.
 *
 * Timing rules for the whole app:
 * - Tap timestamps: `eventClockMs`/`nowMs`, i.e. the monotonic
 *   performance.now() clock. Date.now() is never used — wall-clock jumps
 *   would corrupt the interval math.
 * - Metronome beats: the AUDIO clock inside js/metronome.js; the rAF loop
 *   here only consumes due beats for the visuals. setInterval drives
 *   neither (it coarsely ticks the series timeouts only).
 */

import { createTempoEngine } from './tempo.js';
import { loadSettings, saveSettings, parseSettings, DEFAULT_SETTINGS } from './settings.js';
import { loadMetronomeSettings, saveMetronomeSettings } from './settings.js';
import { initUi } from './ui.js';
import { createWakeLock } from './wakelock.js';
import { createMetronome } from './metronome.js';
import { clampBpm, metronomeBpmOnSwitch, createTempoTapRoll } from './mode.js';
import { createVisual } from './visuals.js';

const settings = loadSettings();
const engine = createTempoEngine(settings);
const ui = initUi();

const metroSettings = loadMetronomeSettings();
const metronome = createMetronome({
  bpm: metroSettings.bpm,
  volume: metroSettings.volume,
  muted: metroSettings.muted,
  beatsPerBar: metroSettings.beatsPerBar,
});
const metroRoll = createTempoTapRoll();
const flashVisual = createVisual(
  metroSettings.visualMode,
  document.getElementById('metro'),
  { reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches },
);

let currentMode = 'tap';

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
  modeTabTap: document.getElementById('mode-tap'),
  modeTabMetronome: document.getElementById('mode-metronome'),
  metro: document.getElementById('metro'),
  metroTapfield: document.getElementById('metro-tapfield'),
  metroBpm: document.getElementById('metro-bpm'),
  metroHint: document.getElementById('metro-hint'),
  beatDots: document.getElementById('beat-dots'),
  metroBpmInput: document.getElementById('metro-bpm-input'),
  metroMinus: document.getElementById('metro-minus'),
  metroPlus: document.getElementById('metro-plus'),
  metroPlay: document.getElementById('metro-play'),
  metroVolume: document.getElementById('metro-volume'),
  metroMute: document.getElementById('metro-mute'),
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

/* ---------- Mode switching & handoff ----------
   Both handoffs below are the SPEC's semantics (see README):
   - Tap → Metronome: prefer the measured reference BPM; else the last
     persisted metronome tempo; else 120.
   - Metronome → Tap: series are reset and the metronome BPM becomes the
     reference (series 1), so new measured taps are deviations vs it.
   Play state never survives a switch: it belongs to one mode only. */

function setMode(next) {
  if (next === currentMode) return;

  // Bail out of any open overlay first — #history (its host) may vanish.
  if (els.graphDialog.open) els.graphDialog.close();

  if (next === 'metronome') {
    metronome.setBpm(metronomeBpmOnSwitch({
      referenceBpm: engine.getState().referenceBpm,
      savedBpm: metroSettings.bpm,
    }));
    metroRoll.reset();
  } else {
    if (metronome.isPlaying()) stopMetronome(); // playing → stop silently
    engine.reset();
    engine.setReference(metronome.getBpm());
    metroRoll.reset();
  }

  currentMode = next;
  document.body.classList.toggle('mode-metronome', next === 'metronome');
  els.modeTabTap.classList.toggle('active', next === 'tap');
  els.modeTabTap.setAttribute('aria-pressed', String(next === 'tap'));
  els.modeTabMetronome.classList.toggle('active', next === 'metronome');
  els.modeTabMetronome.setAttribute('aria-pressed', String(next === 'metronome'));

  if (next === 'tap') {
    renderAll(); // shows "Reference locked: <bpm> BPM" from the handoff
  } else {
    updateMetroBpmDisplay();
  }
}

/* ---------- Mode swipe + tempo taps (shared gesture surfaces) ----------
   The two modes behave like pages of a pager: METRONOME sits to the
   RIGHT of Tap. Finger swipe LEFT → Metronome, finger swipe RIGHT → Tap
   (standard pager directions; invert the two branches to mirror it).

   WHY screen taps dispatch on POINTERUP: the same finger both taps and
   swipes, so a pointerdown cannot be dispatched blindly. The tap keeps
   its ORIGINAL pointerdown timestamp (captured to the ms above), so
   tempo accuracy is untouched — only the visual update waits for the
   release. Keyboard/pedal taps stay immediate like before.
   Threshold (48 px) must dwarf the wiggle of a fast thumb tap:
   accidental swipes during rhythm tapping would otherwise switch modes
   mid-song. Vertical-dominant travel never swipes. */

// NOTE: handlers attach to their own surfaces ONLY. The graph, its buttons
// and the metronome controls all live outside #metro-tapfield / #tap-zone,
// so interacting with them can never register as a tap or a swipe.
const SWIPE_THRESHOLD_PX = 48;

function bindModeSwipe(surface, onTap) {
  let gesture = null; // { pointerId, x, y, timeMs, decided, dead, swiped }

  surface.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || gesture) return;
    // preventDefault stops double-tap zoom / scrolling / text selection.
    event.preventDefault();
    gesture = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      timeMs: eventClockMs(event), // the tap's true timestamp, if it is a tap
      decided: false, // horizontal vs vertical verdict not made yet
      dead: false, // decided vertical → neither tap nor swipe
      swiped: false,
    };
    // Capture: a swipe that leaves the surface keeps tracking and still
    // ends here (pointerup fires on the capturing element).
    try {
      surface.setPointerCapture?.(event.pointerId);
    } catch {
      /* capture unsupported → swipe only works when released on-surface */
    }
  });

  surface.addEventListener('pointermove', (event) => {
    if (!gesture || event.pointerId !== gesture.pointerId || gesture.swiped || gesture.dead) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    // Dead-zone first: under ~12 px the pointer could still be either a
    // tap or a swipe — no verdict, keep collecting.
    if (!gesture.decided && Math.hypot(dx, dy) < 12) return;
    if (!gesture.decided) {
      gesture.decided = true;
      if (Math.abs(dx) < Math.abs(dy)) {
        gesture.dead = true; // vertical travel: neither swipe nor tap
        return;
      }
    }
    if (Math.abs(dx) < SWIPE_THRESHOLD_PX) return;
    const goingRight = dx > 0;
    if (goingRight && currentMode === 'metronome') setMode('tap');
    else if (!goingRight && currentMode === 'tap') setMode('metronome');
    else return; // wrong direction for this page — stays a dead gesture
    gesture.swiped = true; // consumed as a swipe; never a tap
  });

  for (const type of ['pointerup', 'pointercancel']) {
    surface.addEventListener(type, (event) => {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const g = gesture;
      gesture = null;
      if (g.swiped || g.dead || type === 'pointercancel') return; // not a tap
      onTap(g.timeMs); // original pointerdown timestamp → timing stays exact
    });
  }
}

bindModeSwipe(els.tapZone, handleTap);
bindModeSwipe(els.metroTapfield, (t) => metroTempoTap(t));

/* ---------- Metronome: tap-to-set, buttons, start/stop ---------- */

/** Persist + apply + display. Every tempo path funnels through here. */
function applyMetroBpm(bpm) {
  metronome.setBpm(bpm);
  if (metroSettings.bpm !== bpm) {
    metroSettings.bpm = bpm;
    saveMetronomeSettings(metroSettings); // last metronome tempo persists
  }
  updateMetroBpmDisplay(bpm);
}

function updateMetroBpmDisplay(bpm = metronome.getBpm()) {
  els.metroBpm.textContent = String(bpm ?? '—');
  // Never fight a user who is typing — sync only when the input is idle.
  if (document.activeElement !== els.metroBpmInput) {
    els.metroBpmInput.value = String(bpm ?? '');
  }
}

function metroAdjust(delta) {
  applyMetroBpm(clampBpm(metronome.getBpm() + delta));
}

/** Tap on the metronome stage (or Right Arrow): sets the tempo live. */
async function metroTempoTap(now) {
  // Warms up the AudioContext inside this gesture so the first ▶ press
  // needs no extra unlock round-trip on iOS.
  await metronome.ensureAudio();
  metroRoll.tap(now);
  const bpm = metroRoll.getBpm(); // null until the 3rd tap (spec)
  if (bpm != null) applyMetroBpm(bpm);
  else updateMetroBpmDisplay();
}

function showMetroHint() {
  els.metroHint.textContent =
    '🔇 No sound yet — press ▶ again. On iPhone/iPad the silent/ringer switch mutes Web Audio.';
  els.metroHint.hidden = false;
}

function hideMetroHint() {
  els.metroHint.hidden = true;
}

/* Beat visuals: one rAF loop consumes due beats from the AUDIO clock and
   pushes them to the flash mode + dots. Zero frames at rest (same
   convention as the graph pulse loop). */
let beatRafId = null;

function setDots(currentBeat) {
  [...els.beatDots.children].forEach((dot, index) => {
    dot.classList.toggle('on', index === currentBeat);
  });
}

function beatLoop() {
  for (const { beat } of metronome.takeDueBeats()) {
    flashVisual.show(beat);
    setDots(beat);
  }
  if (metronome.isPlaying()) {
    beatRafId = requestAnimationFrame(beatLoop);
  } else {
    beatRafId = null;
  }
}

function startBeatLoop() {
  if (beatRafId === null) beatRafId = requestAnimationFrame(beatLoop);
}

function stopBeatLoop() {
  if (beatRafId !== null) cancelAnimationFrame(beatRafId);
  beatRafId = null;
  flashVisual.reset();
  setDots(-1);
}

function updatePlayButton() {
  const playing = metronome.isPlaying();
  els.metroPlay.textContent = playing ? '■ Stop' : '▶ Start';
  els.metroPlay.classList.toggle('playing', playing);
}

function stopMetronome() {
  metronome.stop();
  stopBeatLoop();
  updatePlayButton();
}

async function startMetronome() {
  metroRoll.reset();
  const state = await metronome.start();
  if (state !== 'running') {
    // Autoplay policy or Silent-mode block: keep everything visible but
    // explain — never leave the user tapping a dead-silent metronome.
    showMetroHint();
    return;
  }
  hideMetroHint();
  updatePlayButton();
  startBeatLoop();
}

async function metroLeftAction() {
  if (metronome.isPlaying()) {
    // Stop + return to Tap mode: the metronome BPM becomes the reference.
    stopMetronome();
    setMode('tap');
  } else {
    await startMetronome();
  }
}

els.metroPlay.addEventListener('click', async () => {
  els.metroPlay.blur(); // keep pedal arrows alive for the keydown router
  if (metronome.isPlaying()) stopMetronome();
  else await startMetronome();
});

/**
 * ±1 BPM buttons with long-press auto-repeat (hold to slide).
 * WHY pointer events, not click: repeat needs down/up semantics; and a
 * click handler would double-fire after pointerdown. Preventing default
 * on pointerdown suppresses the ghost click on touch devices.
 */
function bindNudge(button, delta) {
  let holdTimer = null;
  let repeatTimer = null;
  const stopRepeat = () => {
    clearTimeout(holdTimer);
    clearInterval(repeatTimer);
    holdTimer = repeatTimer = null;
  };
  button.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary) return;
    event.preventDefault();
    metroAdjust(delta);
    holdTimer = setTimeout(() => {
      repeatTimer = setInterval(() => metroAdjust(delta), 85);
    }, 420);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    button.addEventListener(type, stopRepeat);
  }
  button.addEventListener('click', () => button.blur()); // pedal-safe focus
}

bindNudge(els.metroMinus, -1);
bindNudge(els.metroPlus, 1);

// Blur so a clicked +/- (or any metro control) never swallows pedal arrows.
for (const button of [els.metroPlay, els.metroMute]) {
  button.addEventListener('click', () => button.blur());
}

els.metroBpmInput.addEventListener('change', () => {
  // Clamps through applyMetroBpm → parseSettings-equivalent for the range.
  applyMetroBpm(clampBpm(els.metroBpmInput.value));
});
els.metroBpmInput.addEventListener('blur', () => updateMetroBpmDisplay());

els.metroVolume.addEventListener('input', () => {
  const volume = Number(els.metroVolume.value) / 100;
  metronome.setVolume(volume);
  metroSettings.volume = volume;
  saveMetronomeSettings(metroSettings);
});

els.metroMute.addEventListener('click', () => {
  const muted = !metroSettings.muted;
  metronome.setMuted(muted);
  metroSettings.muted = muted;
  saveMetronomeSettings(metroSettings);
  els.metroMute.setAttribute('aria-pressed', String(muted));
  els.metroMute.textContent = muted ? '🔇 Muted' : '🔇 Mute';
});

/* ---------- Mode tabs ---------- */

els.modeTabTap.addEventListener('click', () => {
  setMode('tap');
  els.modeTabTap.blur();
});

els.modeTabMetronome.addEventListener('click', () => {
  setMode('metronome');
  els.modeTabMetronome.blur();
});

/* ---------- Input: keyboard (incl. AirTurn pedal = arrow keys) ---------- */

/**
 * True when the key should be ignored because it is meant for a form
 * control (e.g. arrows inside number inputs must not tap). The enlarged-
 * graph dialog is NOT treated this way: its focus delegate is the dialog
 * element itself, so pedal arrows keep working there.
 */
function isFormTarget(event) {
  const el = event.target;
  return el instanceof Element && el.closest('input, select, textarea, button');
}

document.addEventListener('keydown', (event) => {
  if (els.settingsDialog.open) return; // settings owns the keyboard
  if (isFormTarget(event)) return;

  if (event.code === 'Escape') {
    exitImmersive();
    return;
  }

  if (currentMode === 'metronome') {
    // Per-mode pedal mapping (README table). ArrowRight/Left guard
    // against auto-repeat; Up/Down DELIBERATELY allow it — holding
    // nudges the tempo in steps, which players expect.
    if (event.code === 'ArrowRight') {
      event.preventDefault();
      metroTempoTap(eventClockMs(event));
    } else if (event.code === 'ArrowLeft') {
      event.preventDefault();
      metroLeftAction();
    } else if (event.code === 'ArrowUp') {
      event.preventDefault();
      metroAdjust(1);
    } else if (event.code === 'ArrowDown') {
      event.preventDefault();
      metroAdjust(-1);
    }
    return;
  }

  // Tap mode: holding a key/pedal must machine-gun taps — ignore repeats.
  if (event.repeat) return;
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
   which nobody can perceive on a 3 s timeout. Also expires the
   metronome tap-to-set roll. */
setInterval(() => {
  if (engine.tick(nowMs())) renderAll();
  if (currentMode === 'metronome' && metroRoll.tick(nowMs())) {
    updateMetroBpmDisplay(); // roll expired → back to the applied BPM
  }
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
   fullscreen, and dialogs give backdrop, Escape handling and z-order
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

// First paint (also re-renders after any settings change), plus a correct
// metronome stage before the first mode switch.
renderAll();
updateMetroBpmDisplay();
