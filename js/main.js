/**
 * Entry point: wires input events → engines → UI rendering.
 * All the app's side effects live here — listeners, lock timer, pulse
 * animation loop, graph dialog, immersive mode (CSS class toggling +
 * native Fullscreen API lifecycles), metronome mode wiring (audio start,
 * beat visuals, long-press buttons), auto-BPM (mic) wiring, wake lock,
 * settings dialog — so the modules it imports stay testable and reusable.
 *
 * Timing rules for the whole app:
 * - Tap timestamps: `eventClockMs`/`nowMs`, i.e. the monotonic
 *   performance.now() clock. Date.now() is never used — wall-clock jumps
 *   would corrupt the interval math.
 * - Metronome beats: the AUDIO clock inside js/metronome.js; the rAF loop
 *   here only consumes due beats for the visuals. setInterval drives
 *   neither (it coarsely ticks the series timeouts only).
 * - Auto (mic): the ANALYSIS engine owns its own audio chain entirely
 *   (js/autoBpm.js); this file only consumes its events and decides what
 *   to display (the pure choice math lives in js/mode.js).
 */

import { createTempoEngine } from './tempo.js';
import {
  loadSettings,
  saveSettings,
  parseSettings,
  DEFAULT_SETTINGS,
  loadMetronomeSettings,
  saveMetronomeSettings,
  loadKeysSettings,
  saveKeysSettings,
  keyActionOrder,
  loadPedalBehavior,
  savePedalBehavior,
} from './settings.js';
import { initUi } from './ui.js';
import { createWakeLock } from './wakelock.js';
import { createMetronome } from './metronome.js';
import { createAutoBpm } from './autoBpm.js';
import {
  clampBpm,
  metronomeBpmOnSwitch,
  createTempoTapRoll,
  pickAutoBpm,
  freshTapBpm,
} from './mode.js';
import { createVisual } from './visuals.js';
import { releaseEditorFocus } from './input.js';
import {
  DEFAULT_KEYS,
  KEY_VIEWS,
  createKeyRouter,
  formatCode,
  shortKeyLabel,
  functionBoundTo,
} from './keys.js';
import { createOnboarding } from './onboarding.js';
import { initAbout } from './about.js';
import { afterStartupSplash } from './splash.js';

const about = initAbout();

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

/* ---------- Auto (microphone) tempo: state + plumbing ----------
   The engine (js/autoBpm.js) is the ONLY piece that knows the library;
   everything below stores its output, decides which auto value to SHOW
   (tap guidance included, via pure helpers from mode.js) and routes
   events into the same render pipeline as taps. */
const autoEngine = createAutoBpm();
const autoUi = {
  status: 'off', // off | listening | settling | locked
  reading: null, // last reading { bpm, bpmExact, confidence, candidates }
  confidence: null,
  display: null, // what the UI shows right now { bpm, viaTap, label }
  points: [], // committed graph points [{ bpm, viaTap }] (memory only, like series)
  lastPointMs: 0,
  hint: null, // { kind, tone: 'red'|'yellow'|'info', text } — error/hint text
};

// Graph point sampling: roughly ONE committed auto point every 2 s is
// enough to read a tempo trend; the live value updates the last point in
// real time between commits (same provisional-point idea as tapping).
const AUTO_POINT_GAP_MS = 2000;
const AUTO_POINT_MAX = 40;
/** The provisional auto point pulses for a moment after each reading. */
const AUTO_PULSE_MS = 1400;

/** Monotonic ms of the most recent tap anywhere in Tap mode (null when none). */
let lastTapMs = null;

/**
 * The auto value to display right now: the library's value, or — when a
 * fresh tap tempo exists inside the SAME window everything else uses (the
 * series timeout) — the nearest candidate/derived multiple to it.
 */
function currentAutoDisplay(now) {
  const reading = autoUi.reading;
  if (!reading || !Number.isFinite(reading.bpm)) return null;
  const tap = freshTapBpm(lastState, lastTapMs, now, settings.timeoutMs);
  return pickAutoBpm(reading.bpm, reading.candidates, tap);
}

/**
 * Snapshot for ui.render/drawGraphs: null when auto has nothing to show,
 * so the tap-only UI path runs byte-identical to before.
 */
function autoView() {
  const active = autoEngine.isRunning();
  const emptyAfterRun = !active && autoUi.points.length === 0;
  if (!active && emptyAfterRun && !autoUi.hint) return null;
  autoUi.display = currentAutoDisplay(nowMs());
  return {
    active,
    status: autoUi.status,
    confidence: autoUi.confidence,
    display: autoUi.display,
    points: autoUi.points,
    live: active ? autoUi.display : null,
    hint: autoUi.hint,
  };
}

function renderAll() {
  lastState = engine.getState();
  ui.render(lastState, settings, autoView());
}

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
  autoToggle: document.getElementById('auto-toggle'),
  autoChip: document.getElementById('auto-chip'),
  autoVia: document.getElementById('auto-via'),
  autoIosNote: document.getElementById('auto-ios-note'),
  keyRows: document.getElementById('key-rows'),
  keysHint: document.getElementById('keys-hint'),
  keysConflict: document.getElementById('keys-conflict'),
  keysConflictText: document.getElementById('keys-conflict-text'),
  keysConflictReplace: document.getElementById('keys-conflict-replace'),
  keysConflictCancel: document.getElementById('keys-conflict-cancel'),
  keysDefaults: document.getElementById('keys-defaults'),
  pedalIndicator: document.getElementById('pedal-indicator'),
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

function handleTap(now) {
  const previousAutoBpm = autoUi.display?.bpm;
  lastTapMs = now;
  engine.tap(now);
  renderAll();
  // A first live BPM exists from the second tap on — until then there is
  // nothing provisional to animate.
  if (lastState.liveBpm != null) ensurePulseLoop();
  onboarding.notify({ type: 'tap', previousAutoBpm });
}

function handleReset() {
  engine.reset();
  lastTapMs = null;
  // Auto graph points are history of the same transient kind as series —
  // a reset clears them too. The MIC is untouched: auto keeps listening.
  autoUi.points = [];
  autoUi.lastPointMs = 0;
  renderAll();
  onboarding.notify({ type: 'reset' }); // the tour honours user resets
}

/* ---------- Mode switching & handoff ----------
   Ordinary switches (tabs, swipes, the stop-and-return action) run the
   SPEC's handoffs:
   - Tap → Metronome: prefer the measured reference BPM; else the last
     persisted metronome tempo; else 120.
   - Metronome → Tap: series are reset and the metronome BPM becomes the
     reference (series 1), so new measured taps are deviations vs it.
     Play state never survives an ordinary switch.
   KEY/UI navigation (prev/next view) passes navigation: true: it ONLY
   flips the view — play state, series and the metronome BPM stay exactly
   as they are (spec: navigating must never start or stop the metronome). */

function setMode(next, { navigation = false, action } = {}) {
  if (next === currentMode) return;

  // Bail out of any open overlay first — #history (its host) may vanish.
  if (els.graphDialog.open) els.graphDialog.close();

  let handoffBpm;
  if (!navigation) {
    if (next === 'metronome') {
      metronome.setBpm(metronomeBpmOnSwitch({
        referenceBpm: engine.getState().referenceBpm,
        savedBpm: onboarding.isActive() ? metronome.getBpm() : metroSettings.bpm,
      }));
      metroRoll.reset();
    } else {
      if (metronome.isPlaying() || metroStart) stopMetronome();
      engine.reset();
      handoffBpm = metronome.getBpm();
      engine.setReference(handoffBpm);
      metroRoll.reset();
    }
  }

  currentMode = next;
  document.body.classList.toggle('mode-metronome', next === 'metronome');
  els.modeTabTap.classList.toggle('active', next === 'tap');
  els.modeTabTap.setAttribute('aria-pressed', String(next === 'tap'));
  els.modeTabMetronome.classList.toggle('active', next === 'metronome');
  els.modeTabMetronome.setAttribute('aria-pressed', String(next === 'metronome'));

  if (next === 'tap') {
    renderAll(); // shows "Reference locked: <bpm> BPM" after the handoff
  } else {
    updateMetroBpmDisplay();
  }
  onboarding.notify({ type: 'mode', handoffBpm, action });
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
    // preventDefault also suppresses the focus-changing mousedown, so a
    // BPM edit the keyboard was dismissed from stays FOCUSED — and Chrome
    // Android then resurfaces the hidden keyboard on this very tap instead
    // of registering it. Commit + release the edit first (see input.js):
    releaseEditorFocus(document.activeElement, surface);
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
  if (!onboarding.isActive() && metroSettings.bpm !== bpm) {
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

/** Tap on the metronome stage: sets the tempo live. */
async function metroTempoTap(now) {
  // Warms up the AudioContext inside this gesture so the first ▶ press
  // needs no extra unlock round-trip on iOS.
  await metronome.ensureAudio();
  registerMetroTap(now);
}

/**
 * One tap into the metronome tap-to-set roll (the SAME computeBpm window
 * as Tap mode): applies from the 3rd tap, expires after 3 s of silence.
 * Split from metroTempoTap so the stop-and-re-tap pedal flow can feed the
 * stop-press in as a tap without an unneeded audio unlock round-trip.
 */
function registerMetroTap(now) {
  metroRoll.tap(now);
  const bpm = metroRoll.getBpm(); // null until the 3rd tap (spec)
  if (bpm != null) {
    applyMetroBpm(bpm);
    onboarding.notify({ type: 'metro-tap' }); // tour: tap-to-set task
  } else {
    updateMetroBpmDisplay();
  }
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

let metroStart;
function stopMetronome(action) {
  metroStart = null;
  metronome.stop();
  stopBeatLoop();
  updatePlayButton();
  onboarding.notify({ type: 'metro-stop', action });
}

async function startMetronome(action) {
  if (metroStart) return;
  const request = {};
  metroStart = request;
  metroRoll.reset();
  // Auto → Metronome (spec): starting the click consumes the CURRENT auto
  // tempo (captured + rounded before the mic drops) and ALWAYS stops auto
  // — the click would dominate the analysis, and the mic must be off
  // while the metronome plays. No auto value → nothing changes here.
  const autoNow = autoEngine.isRunning() ? currentAutoDisplay(nowMs()) : null;
  if (autoEngine.isRunning() || autoEngine.isStarting()) stopAutoEngine();
  if (autoNow != null) {
    applyMetroBpm(clampBpm(autoNow.bpm)); // same rounding as a tap tempo
  }
  // Unlock from the gesture, but don't schedule playback if the user
  // closed the tour (or stopped) while audio was being unlocked.
  let state = await metronome.ensureAudio();
  if (metroStart !== request) return;
  if (state === 'running') state = await metronome.start();
  if (metroStart !== request) {
    if (!metroStart && metronome.isPlaying()) stopMetronome();
    return;
  }
  metroStart = null;
  if (state !== 'running') {
    // Autoplay policy or Silent-mode block: keep everything visible but
    // explain — never leave the user tapping a dead-silent metronome.
    showMetroHint();
    return;
  }
  hideMetroHint();
  updatePlayButton();
  startBeatLoop();
  onboarding.notify({ type: 'metro-start', action });
}

async function metroLeftAction(action) {
  if (metronome.isPlaying()) {
    // Stop + return to Tap mode: the metronome BPM becomes the reference.
    stopMetronome(action);
    setMode('tap', { action });
  } else {
    await startMetronome(action);
  }
}

els.metroPlay.addEventListener('click', async () => {
  els.metroPlay.blur(); // keep pedal arrows alive for the keydown router
  if (metronome.isPlaying() || metroStart) stopMetronome();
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

let committingMetroBpm = false;
function commitMetroBpmInput() {
  // Explicit Enter and the browser's change event share the same commit.
  // Blurring from Enter can synchronously fire change again.
  if (committingMetroBpm) return;
  committingMetroBpm = true;
  try {
    applyMetroBpm(clampBpm(els.metroBpmInput.value));
    els.metroBpmInput.blur();
    onboarding.notify({ type: 'metro-bpm' });
  } finally {
    committingMetroBpm = false;
  }
}
els.metroBpmInput.addEventListener('change', commitMetroBpmInput);
els.metroBpmInput.addEventListener('blur', () => updateMetroBpmDisplay());
els.metroBpmInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  commitMetroBpmInput();
});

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

/* ---------- Auto (microphone) tempo: handlers ----------
   One toggle. The mic opens ONLY when auto is on and is released
   COMPLETELY when it turns off (tracks stopped + context closed inside
   the engine). Auto survives mode switches; only metronome START stops
   it — and the user always restarts it explicitly (never automatic). */

function isAppleTouchOs() {
  // iPhone/iPod via the UA; iPadOS 13+ reports the desktop Mac UA but
  // exposes multi-touch — the classic detection pair.
  return /iP(hone|od|ad)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

const AUTO_CHIP_LABELS = {
  off: 'Auto off',
  listening: 'Listening…',
  settling: 'Stabilising…',
  locked: 'Locked',
};

/** Mirror autoUi/autoEngine into the bar's button, chip and notes. */
function updateAutoUi() {
  const running = autoEngine.isRunning();
  els.autoToggle.textContent = running ? '🎤 Stop auto' : '🎤 Auto';
  els.autoToggle.setAttribute('aria-pressed', String(running));

  const chip = autoUi.status === 'off' && !running ? 'Auto off'
    : `${AUTO_CHIP_LABELS[autoUi.status] ?? autoUi.status}` +
      (autoUi.confidence != null ? ` · ${Math.round(autoUi.confidence * 100)} %` : '');
  els.autoChip.textContent = chip;
  els.autoChip.classList.remove('auto-off', 'auto-listening', 'auto-settling', 'auto-locked');
  els.autoChip.classList.add(`auto-${running ? autoUi.status : 'off'}`);

  // Discreet marker when the tap tempo steered the shown value.
  const viaLabel = running ? autoUi.display?.label : null;
  els.autoVia.hidden = !viaLabel;
  if (viaLabel) els.autoVia.textContent = viaLabel;

  // Known-issue note: iOS/iPadOS only, only while the mic is actually on.
  els.autoIosNote.hidden = !(running && isAppleTouchOs());
}

async function toggleAuto() {
  els.autoToggle.blur(); // pedal arrows must never land on a focused button
  if (autoEngine.isStarting()) return; // a start is in flight — wait it out
  if (autoEngine.isRunning()) {
    stopAutoEngine();
  } else {
    // A fresh run starts with fresh data — points, hints and any stale
    // reading from the previous run (series never persist either).
    autoUi.points = [];
    autoUi.lastPointMs = 0;
    autoUi.hint = null;
    autoUi.reading = null;
    autoUi.confidence = null;
    autoUi.status = 'listening';
    refreshAutoDisplay();
    const result = await autoEngine.start(); // mic opens inside this gesture
    if (!result.ok) autoUi.status = 'off';
  }
  updateAutoUi();
  renderAll();
  onboarding.notify({ type: 'auto' }); // tour: the user toggled Auto
}

/**
 * Stop auto and release the mic — one shared path for the Auto toggle,
 * the metronome start and the Tap/Auto context action (spec: Reset all
 * must drop the microphone too). The last-run graph points stay visible
 * until the next start or Reset all clears them.
 */
function stopAutoEngine() {
  autoEngine.stop();
  autoUi.status = 'off';
  autoUi.hint = null;
  autoPulseUntil = 0;
  updateAutoUi();
  onboarding.notify({ type: 'auto' }); // tour: mic state changed
}

/** Recompute the shown auto value + graph live point, then repaint. */
function refreshAutoDisplay() {
  autoUi.display = currentAutoDisplay(nowMs());
}

autoEngine.on('reading', (reading) => {
  autoUi.reading = reading;
  autoUi.confidence = reading.confidence;
  // A reading is proof the mic hears something — the weak hint is obsolete.
  if (autoUi.hint?.kind === 'weak') autoUi.hint = null;
  refreshAutoDisplay();
  // Commit a graph point at most every AUTO_POINT_GAP_MS; between commits
  // the live point (drawn while running) tracks the current value.
  const now = nowMs();
  if (autoUi.display && now - autoUi.lastPointMs >= AUTO_POINT_GAP_MS) {
    autoUi.lastPointMs = now;
    autoUi.points.push({ bpm: autoUi.display.bpm, viaTap: autoUi.display.viaTap });
    if (autoUi.points.length > AUTO_POINT_MAX) autoUi.points.shift();
  }
  autoPulseUntil = now + AUTO_PULSE_MS;
  renderAll();
  ensurePulseLoop();
  onboarding.notify({ type: 'auto-reading' }); // the tour's result step
});

autoEngine.on('status', ({ status }) => {
  autoUi.status = status === 'stopped' ? 'off' : status;
  renderAll();
  updateAutoUi();
  onboarding.notify({ type: 'auto' });
});

autoEngine.on('locked', () => {
  renderAll(); // the lock is a status change users should see reflected
});

autoEngine.on('error', ({ kind, fatal, message }) => {
  if (fatal) autoUi.status = 'off';
  const tone = kind === 'weak' ? 'yellow' : 'red';
  autoUi.hint = { kind, tone, text: message };
  updateAutoUi();
  renderAll();
  onboarding.notify({ type: 'auto-error', kind }); // tour: denied mic etc.
});

els.autoToggle.addEventListener('click', toggleAuto);


/* ---------- Mode tabs ---------- */

els.modeTabTap.addEventListener('click', () => {
  setMode('tap');
  els.modeTabTap.blur();
});

els.modeTabMetronome.addEventListener('click', () => {
  setMode('metronome');
  els.modeTabMetronome.blur();
});

/* ---------- Keyboard & pedal actions ----------
   The mapping (which event.code runs which action) lives in js/keys.js
   and the user's bindings in a versioned settings key; THIS side only
   wires the seven actions once and dispatches what the router consumes.
   Two BT pedals present themselves as plain arrow keys, so: ↓ = tap /
   stop (right pedal), ↑ = context action (left pedal), ←/→ navigate the
   two views. Navigation deliberately never starts or stops the metronome
   (spec) — setMode(..., { navigation: true }) flips the view only. */

/** Reset all (UI button / resetAll binding) — the FULL reset: stops auto
    and releases the mic, stops a playing metronome, wipes series, history
    and the auto graph points, and resets the reference. Key/pedal
    settings are untouched (they are settings, not state). */
function resetAllAction() {
  stopAutoEngine();
  if (metronome.isPlaying()) stopMetronome();
  handleReset(); // renders everything (series, list, graphs, auto bar)
}

/**
 * Toggle Auto via key A or the right pedal in slang-auto mode: one shared
 * gate so BOTH non-button paths behave identically — no START while the
 * metronome is clicking (the mic would hear our own beat), while an
 * already-running auto still stops. The 🎤 Auto BUTTON itself stays
 * direct (the user is looking at it when they press it).
 */
function toggleAutoAction() {
  if (metronome.isPlaying() && !autoEngine.isRunning()) return;
  toggleAuto();
}

/** Tap / Stop (↓): the context-aware right-pedal action. */
function keyTapStop(event) {
  const now = event != null ? eventClockMs(event) : nowMs();
  if (currentMode === 'metronome') {
    if (metronome.isPlaying()) {
      // STOP + this same press becomes tap #1 of a NEW series (spec):
      // the next presses keep building the series, the metronome stays
      // stopped until the user explicitly asks for it.
      stopMetronome('tapStop');
      metroRoll.reset();
      registerMetroTap(now);
      return;
    }
    registerMetroTap(now); // stopped: tap-to-set, from the 3rd tap
    return;
  }
  // Tap/Auto view: the right pedal's configured role, never both.
  if (pedalBehavior === 'auto') {
    toggleAutoAction();
    return;
  }
  handleTap(now); // plain tap — existing series logic; taps steer the auto display
}

/** Context action (↑): reset | start | stop-and-return, per view/state. */
function keyContextAction() {
  if (currentMode === 'metronome') {
    // Playing → stop & return to Tap/Auto with the metronome BPM as the
    // reference (existing metroLeftAction semantics). Stopped → start.
    metroLeftAction('contextAction');
    return;
  }
  resetAllAction(); // full reset: auto off + mic released + metro stopped
}

/** Two-view pager, wrapping — prev/next mirror the swipe navigation. */
function navigate(step) {
  const idx = KEY_VIEWS.indexOf(currentMode);
  if (idx === -1) return;
  const next = KEY_VIEWS[(idx + step + KEY_VIEWS.length) % KEY_VIEWS.length];
  setMode(next, { navigation: !onboarding.usesNavigationHandoff() });
}

/** Show/hide graph (voluntary): toggles the enlarged graph dialog. */
function keyGraphToggle() {
  if (els.graphDialog.open) els.graphDialog.close();
  else openGraph();
}

const keyRouter = createKeyRouter();
keyRouter.on('tapStop', (event) => keyTapStop(event));
keyRouter.on('contextAction', () => keyContextAction());
keyRouter.on('prevView', () => navigate(-1));
keyRouter.on('nextView', () => navigate(1));
keyRouter.on('toggleAuto', () => toggleAutoAction());
keyRouter.on('resetAll', resetAllAction);
keyRouter.on('fullscreen', () => toggleImmersive());
keyRouter.on('graphToggle', keyGraphToggle);
keyRouter.setMapping(loadKeysSettings());

/* ---------- Right-pedal behavior + the on-stage indicator ----------
   The right pedal has two possible roles in the Tap/Auto view — tap
   tempo (default) or toggle Auto-BPM ("Right pedal behavior in
   Tap/Auto"). The indicator in the auto bar shows the CONFIGURED role
   (not whether the mic happens to be on), using the pedal's ACTUAL
   bound key, and is itself a button that flips the role — saved to
   localStorage immediately, so Settings and the indicator can never
   drift apart. */
let pedalBehavior = loadPedalBehavior();

function updatePedalIndicator({ flash = false } = {}) {
  const el = els.pedalIndicator;
  if (!el) return;
  const code = keyRouter.getMapping().tapStop; // the pedal's actual key
  const auto = pedalBehavior === 'auto';
  const actionText = auto ? 'AUTO' : 'TAP';
  const keyText = code ? shortKeyLabel(code) : 'NO KEY ·';
  el.textContent = `${keyText} ${actionText}`;
  el.classList.remove('pedal-tap', 'pedal-auto');
  el.classList.add(auto ? 'pedal-auto' : 'pedal-tap');
  // The indicator describes the configured role, so the aria label
  // spells out what a press does RIGHT NOW and what switching means.
  el.setAttribute(
    'aria-label',
    auto
      ? 'Right pedal toggles Auto-BPM — press to switch to Tap tempo'
      : 'Right pedal registers a tap — press to switch to Toggle Auto-BPM',
  );
  if (flash) {
    el.classList.remove('pedal-flash');
    void el.offsetWidth; // restart the one-shot animation (as in visuals.js)
    el.classList.add('pedal-flash');
  }
}

/** Immediate, synchronous switch of the pedal role (indicator + Settings
    row both funnel here, so the two can never show different modes). */
function setPedalBehavior(next) {
  const behavior = next === 'auto' ? 'auto' : 'tap';
  // auto → tap with a live run: stop it and RELEASE the mic first —
  // silently, per spec (no confirmation). tap → auto starts nothing.
  if (behavior === 'tap' && autoEngine.isRunning()) stopAutoEngine();
  pedalBehavior = behavior;
  savePedalBehavior(behavior);
  updatePedalIndicator({ flash: true });
  renderKeyRows(); // keeps the Settings row in sync (safe when closed)
  onboarding.notify({ type: 'pedal' }); // the tour restores this later
}

els.pedalIndicator.addEventListener('click', () => {
  els.pedalIndicator.blur(); // keys/pedals must never land on a focused button
  setPedalBehavior(pedalBehavior === 'tap' ? 'auto' : 'tap');
});

/* ---------- Input: keyboard (incl. Bluetooth pedals) ---------- */

/**
 * True when the key should be ignored because it is meant for a form
 * control (e.g. arrows inside number inputs must not act). The enlarged-
 * graph dialog is NOT treated this way: its focus delegate is the dialog
 * element itself, so bound pedal keys keep working there.
 */
function isFormTarget(event) {
  const el = event.target;
  return el instanceof Element && el.closest('input, select, textarea, button');
}

document.addEventListener('keydown', (event) => {
  if (about.dialog.open) return;
  if (onboarding.isVerifyingPedals() && !event.repeat && !isFormTarget(event) &&
      !['Tab', 'Escape'].includes(event.code)) {
    // Verification reports the raw code without triggering its binding
    // (a mapped context action could otherwise wipe the practice data).
    onboarding.notify({ type: 'pedal-press', code: event.code });
    event.preventDefault();
    return;
  }
  // Key learning (inside Settings) swallows the key: it is captured for
  // assignment and must NOT also run its old binding.
  if (els.settingsDialog.open) {
    if (keyLearning) handleKeyLearning(event);
    return; // settings owns every other key (arrows adjust its inputs)
  }
  // Focus returns to the About trigger on close. Keep keyboard activation
  // native while allowing other shortcuts (including pedals) right away.
  if (event.target === about.button) {
    if (event.code === 'Enter' || event.code === 'NumpadEnter' || event.code === 'Space') return;
  } else if (isFormTarget(event)) {
    return;
  }

  if (event.code === 'Escape') {
    exitImmersive();
    return;
  }

  const actionId = keyRouter.handleKeydown(event);
  if (actionId != null) {
    // A bound key always stops browser defaults (no page scroll etc.).
    event.preventDefault();
  }
});

/* ---------- Series timeout: lock even when the user simply stops ---------- */
/* Polling every 200 ms (instead of arming a timer on each tap) keeps the
   logic trivial and robust — worst case the series locks 200 ms late,
   which nobody can perceive on a 3 s timeout. Also expires the
   metronome tap-to-set roll. */
setInterval(() => {
  if (engine.tick(nowMs())) {
    renderAll();
    onboarding.notify({ type: 'series-locked' }); // tour: end-a-series step
  }
  if (currentMode === 'metronome' && metroRoll.tick(nowMs())) {
    updateMetroBpmDisplay(); // roll expired → back to the applied BPM
  }
  pollAutoDisplayDrift();
}, 200);

/**
 * Auto display may decay WITHOUT any event: tap guidance expires with the
 * series-timeout window ("fresh" taps go stale) and the confidence lives
 * between readings. The 200 ms poll re-renders only when the SHOWN value
 actually changed — no render churn at rest.
 */
function pollAutoDisplayDrift() {
  if (!autoEngine.isRunning()) return;
  const before = autoUi.display;
  refreshAutoDisplay();
  const after = autoUi.display;
  if (after?.bpm !== before?.bpm || after?.viaTap !== before?.viaTap) renderAll();
}

/* ---------- Provisional-point pulse ----------
   While a series is in progress, its point on the graph pulses. Auto
   (mic) readings pulse the same way: each reading re-arms a short window
   (autoPulseUntil), so the auto line's last point animates while readings
   flow and the anim can coast to a stop ~1.4 s after the last one — the
   app still animates zero frames at rest. Only the canvases are redrawn
   here (cheap) — the DOM list/text is NOT touched at 60 fps. */
let pulseRafId = null;
let autoPulseUntil = 0;
let pulseHadTapping = false;

function pulseLoop() {
  const now = nowMs();
  const state = engine.getState();
  ui.drawGraphs(state, settings, now, autoView());
  const tapping = state.phase === 'tapping';
  const autoPulsing = autoEngine.isRunning() && now < autoPulseUntil;
  if (tapping || autoPulsing) {
    pulseHadTapping = tapping;
    pulseRafId = requestAnimationFrame(pulseLoop);
  } else {
    pulseRafId = null;
    if (pulseHadTapping) {
      pulseHadTapping = false;
      renderAll(); // one final repaint: the point turned solid on lock
    }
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
  // Same FULL reset as the R key / ↑ context action (resetAllAction):
  // auto + mic + metronome + measurements, one shared path.
  resetAllAction();
  // Drop focus so pedal arrow keys are never swallowed by isFormTarget().
  els.resetButton.blur();
});

/* ---------- Settings dialog ---------- */

function openSettings() {
  els.green.value = String(settings.greenThreshold);
  els.yellow.value = String(settings.yellowThreshold);
  // Stored in ms, shown in seconds: it is "3 seconds" to a musician.
  els.timeout.value = String(settings.timeoutMs / 1000);
  // Keys are STAGED: edits apply on Save, Cancel drops them — the same
  // contract the tempo/timeout fields already have.
  stagedKeys = { ...keyRouter.getMapping() };
  cancelKeyLearning();
  hideKeyConflict();
  renderKeyRows();
  onboarding.refreshHelpSection(); // Help checkbox ↔ stored onboarding state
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
  // Commit the staged key bindings: live router + localStorage together.
  keyRouter.setMapping(stagedKeys);
  saveKeysSettings(stagedKeys);
  updatePedalIndicator(); // the tapStop key name may have changed
  renderAll();
  onboarding.notify({ type: 'keys' }); // tour: keyboard/pedal configure task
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

/* ---------- Keyboard & Pedals settings ----------
   Rows are staged copies of the live mapping (applied on Save). Learning
   captures the NEXT keydown; a key already used by another action does
   NOT bind silently — a conflict prompt asks before replacing it, so one
   key can never accidentally drive two actions. */

let stagedKeys = { ...DEFAULT_KEYS };
/** Learning state: { actionId } while waiting for the next keypress. */
let keyLearning = null;
/** Conflict state: { code, actionId, existingActionId } awaiting Replace/Cancel. */
let keyConflict = null;

const KEY_HINT_DEFAULT = '“Change” captures your next keypress (Esc cancels).';

function renderKeyRows() {
  els.keyRows.replaceChildren();

  // Right pedal behavior: a MODE, not a binding — changes apply
  // immediately (like the indicator click), never staged.
  const behaviorRow = document.createElement('div');
  behaviorRow.className = 'key-row pedal-behavior-row';
  const behaviorLabel = document.createElement('span');
  behaviorLabel.className = 'key-label';
  behaviorLabel.textContent = 'Right pedal behavior in Tap/Auto';
  behaviorLabel.id = 'pedal-behavior-label';
  const behaviorButtons = document.createElement('span');
  behaviorButtons.className = 'pedal-behavior-buttons';
  behaviorButtons.setAttribute('role', 'group');
  behaviorButtons.setAttribute('aria-labelledby', 'pedal-behavior-label');
  for (const option of [
    { value: 'tap', label: 'Tap tempo' },
    { value: 'auto', label: 'Toggle Auto' },
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-small pedal-behavior-option';
    button.textContent = option.label;
    button.setAttribute('aria-pressed', String(pedalBehavior === option.value));
    button.addEventListener('click', () => {
      button.blur();
      setPedalBehavior(option.value); // immediate: indicator + storage + row
    });
    behaviorButtons.appendChild(button);
  }
  behaviorRow.append(behaviorLabel, behaviorButtons);
  els.keyRows.appendChild(behaviorRow);

  for (const action of keyActionOrder) {
    const row = document.createElement('div');
    row.className = 'key-row';

    const label = document.createElement('span');
    label.className = 'key-label';
    label.textContent = action.label;
    if (action.optional) {
      const tag = document.createElement('small');
      tag.className = 'key-unbound';
      tag.textContent = ' (optional)';
      label.appendChild(tag);
    }

    const value = document.createElement('span');
    value.className = 'key-value';
    const code = stagedKeys[action.id];
    value.textContent = formatCode(code);
    if (!code) value.classList.add('key-unbound');
    if (keyLearning?.actionId === action.id) {
      value.classList.add('learning');
      value.textContent = 'Press a key…';
    }

    const change = document.createElement('button');
    change.type = 'button';
    change.className = 'btn btn-small key-change';
    change.textContent = 'Change';
    change.addEventListener('click', () => {
      change.blur(); // never let a focused button swallow the capture
      startKeyLearning(action.id);
    });

    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'btn btn-small key-clear';
    clear.textContent = 'Clear';
    clear.disabled = !code;
    clear.addEventListener('click', () => {
      if (keyLearning?.actionId === action.id) cancelKeyLearning();
      stagedKeys[action.id] = null;
      hideKeyConflict();
      renderKeyRows();
    });

    row.append(label, value, change, clear);
    els.keyRows.appendChild(row);
  }
  // The learning state always wins the hint line so the user knows why
  // "nothing happens" while a keypress is being swallowed.
  els.keysHint.textContent = keyLearning
    ? 'Press any key for “' + keyActionOrder.find((a) => a.id === keyLearning.actionId)?.label + '” — Esc cancels.'
    : KEY_HINT_DEFAULT;
}

function startKeyLearning(actionId) {
  hideKeyConflict();
  keyLearning = { actionId };
  renderKeyRows();
}

function cancelKeyLearning() {
  keyLearning = null;
  renderKeyRows();
}

function hideKeyConflict() {
  keyConflict = null;
  els.keysConflict.hidden = true;
  els.keysConflictText.textContent = '';
}

function showKeyConflict(code, actionId, existingActionId) {
  keyConflict = { code, actionId, existingActionId };
  const existingLabel = keyActionOrder.find((a) => a.id === existingActionId)?.label;
  const newLabel = keyActionOrder.find((a) => a.id === actionId)?.label;
  els.keysConflictText.textContent =
    `⚠ ${code} is already used by “${existingLabel}”. Give it to “${newLabel}” instead? “${existingLabel}” becomes unbound.`;
  els.keysConflict.hidden = false;
  renderKeyRows();
}

/**
 * Capture the key for a learning assignment. Runs from the document
 * keydown listener ONLY while the settings dialog is open and learning is
 * active — the key is swallowed here and must never execute its old
 * binding (per spec).
 */
function handleKeyLearning(event) {
  event.preventDefault();
  event.stopPropagation();
  const { actionId } = keyLearning;
  if (event.code === 'Escape') {
    // Esc cancels learning; it is never a usable binding (it owns dialogs).
    cancelKeyLearning();
    return;
  }
  if (!event.code) return; // some virtual keyboards send codeless events
  const existing = functionBoundTo(stagedKeys, event.code);
  if (existing && existing !== actionId) {
    showKeyConflict(event.code, actionId, existing);
    return; // no silent overwrite: the user decides
  }
  stagedKeys[actionId] = event.code;
  keyLearning = null;
  hideKeyConflict();
  renderKeyRows();
}

els.keysConflictReplace.addEventListener('click', () => {
  els.keysConflictReplace.blur(); // keys must never land on a focused button
  if (!keyConflict) return;
  // Replace: the old action's binding is removed, nothing double-fires.
  stagedKeys[keyConflict.existingActionId] = null;
  stagedKeys[keyConflict.actionId] = keyConflict.code;
  keyLearning = null;
  hideKeyConflict();
  renderKeyRows();
});

els.keysConflictCancel.addEventListener('click', () => {
  els.keysConflictCancel.blur();
  hideKeyConflict();
  renderKeyRows();
});

els.keysDefaults.addEventListener('click', () => {
  cancelKeyLearning();
  hideKeyConflict();
  stagedKeys = { ...DEFAULT_KEYS };
  renderKeyRows();
});

// Leaving the dialog any other way (Cancel button, Esc, backdrop) drops
// the staged edits — nothing was persisted, so nothing must stick.
els.settingsDialog.addEventListener('close', () => {
  // Native dialogs restore focus to the opener after closing. Leaving
  // that button focused would swallow the tour's pedal/keyboard input.
  els.settingsButton.blur();
  cancelKeyLearning();
  hideKeyConflict();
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
  ui.drawGraphs(lastState, settings, 0, autoView());
});
resizeObserver.observe(els.graph);
resizeObserver.observe(ui.canvases.large);

/* ---------- Extras ---------- */

createWakeLock();

/* ---------- Interactive introduction (onboarding) ----------
   The tour module (js/onboarding.js) decides nothing about the app: it
   gets a NARROW controller — reads of live state, existing actions and
   a snapshot/restore pair that isolates pre-tour measurements. The tour
   NEVER starts the mic or metronome by itself; it only reacts to the
   app's real events, feed in via onboarding.notify(...) above. */
const reducedMotion =
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const onboarding = createOnboarding({
  reducedMotion,

  /* --- reads (live, never stale) --- */
  getEngineState: () => engine.getState(),
  getAutoSnapshot: () => ({
    running: autoEngine.isRunning(),
    starting: autoEngine.isStarting(),
    status: autoUi.status,
    confidence: autoUi.confidence,
    analyzedBpm: autoUi.reading?.bpm,
    display: autoUi.display, // { bpm, viaTap, label } | null — tap steering
  }),
  getCurrentMode: () => currentMode,
  isMetronomePlaying: () => metronome.isPlaying(),
  getMetronomeBpm: () => metronome.getBpm(),
  getPedalBehavior: () => pedalBehavior,
  getThresholds: () => ({
    green: settings.greenThreshold,
    yellow: settings.yellowThreshold,
  }),
  getTimeoutSeconds: () => settings.timeoutMs / 1000,
  keyLabel: (actionId) => {
    const code = keyRouter.getMapping()[actionId];
    return code ? shortKeyLabel(code) : null;
  },

  /* --- existing actions (one shared path, no forks) --- */
  setPedalBehavior,
  stopAuto: () => {
    if (autoEngine.isRunning() || autoEngine.isStarting()) stopAutoEngine();
  },
  stopMetronomeIfPlaying: () => {
    if (metronome.isPlaying() || metroStart) stopMetronome();
  },
  goToView: (mode) => {
    // navigation:true flips the view ONLY — never starts or stops
    // anything (the tour stages the stage; the demo is still the user's).
    if (mode !== currentMode) setMode(mode, { navigation: true });
  },
  closeSettingsDialogIfOpen: () => {
    if (els.settingsDialog.open) els.settingsDialog.close();
  },
  exitImmersiveIfActive: () => {
    if (document.body.classList.contains('immersive') || nativeFsElement()) {
      exitImmersive();
    }
  },
  renderAll: () => {
    renderAll();
    updateMetroBpmDisplay();
    updatePedalIndicator();
  },

  /* --- data isolation: guide measurements must never eat user data --- */
  getSnapshot: () => ({
    tapSession: engine.snapshotSession(),
    lastTapMs,
    autoPoints: [...autoUi.points],
    metroBpm: metronome.getBpm(),
    mode: currentMode,
    pedalBehavior,
  }),
  restoreSnapshot: (snapshot) => {
    engine.restoreSession(snapshot.tapSession);
    lastTapMs = snapshot.lastTapMs;
    autoUi.points = [...snapshot.autoPoints];
    autoUi.reading = null;
    autoUi.confidence = null;
    autoUi.lastPointMs = 0;
    metronome.setBpm(snapshot.metroBpm);
    metroRoll.reset();
    setMode(snapshot.mode, { navigation: true });
  },
  keepPractice: () => applyMetroBpm(metronome.getBpm()),
});

onboarding.initOnboarding();

// First paint (also re-renders after any settings change), plus a correct
// metronome stage before the first mode switch.
renderAll();
updateMetroBpmDisplay();
updatePedalIndicator(); // pedal role indicator starts blue "↓ TAP"
afterStartupSplash(onboarding.maybeShowWelcomeAtStartup);
onboarding.refreshHelpSection(); // Help checkbox reflects stored state
