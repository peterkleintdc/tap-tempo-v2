/**
 * Metronome audio engine. Owns the AudioContext and turns beat-clock math
 * into actual clicks. It deliberately does NOT touch the DOM: the visuals
 * consume due beats via takeDueBeats() from a requestAnimationFrame loop
 * in main.js.
 *
 * Timing contract (the part that must never drift):
 * - Every beat time lives on the AudioContext clock (seconds, monotonic).
 * - A setTimeout loop (25 ms) only RUNS the scheduler; it is never a
 *   timing source. Each run schedules every beat falling inside a
 *   lookahead window (0.12 s) — clicks are queued on the audio clock well
 *   before they sound, which is the standard way to stay sample-accurate
 *   through GC pauses and timer jitter.
 * - setBpm() while playing changes spacing from the NEXT uncommitted beat
 *   onward (see beat-clock.js) — a live tempo change never restarts or
 *   glitches the queue.
 * - While the tab is hidden, browsers throttle setTimeout to >=1 s —
 *   the lookahead window widens to 2 s so the beat survives off-stage
 *   tab switches.
 *
 * iOS rules baked in here:
 * - The AudioContext is created/resumed inside ensureAudio(), which must
 *   be called from a user gesture (a keypress or button click).
 * - Mute = visual only: no click nodes are scheduled at all.
 * - iPhone/iPad can still silence Web Audio through the hardware ringer
 *   switch (Silent mode) — surfaced in the UI hint + README.
 */

import { createBeatClock } from './beat-clock.js';
import { clampBpm } from './mode.js';

const LOOKAHEAD_SEC = 0.12;
const SCHEDULER_INTERVAL_MS = 25;
// Click voicing: a higher pitch + louder, slightly longer envelope makes
// beat 1 distinguishable without any audio files (oscillator only, spec).
const ACCENT_HZ = 1600;
const CLICK_HZ = 1000;
const ACCENT_LEVEL = 1.0;
const CLICK_LEVEL = 0.5;
const ACCENT_DECAY_SEC = 0.08;
const CLICK_DECAY_SEC = 0.055;

/**
 * @param {{ beatsPerBar?: number, bpm?: number, volume?: number, muted?: boolean }} options
 */
export function createMetronome({
  beatsPerBar = 4,
  bpm = 120,
  volume = 0.8,
  muted = false,
} = {}) {
  const clock = createBeatClock({ beatsPerBar });
  clock.setBpm(clampBpm(bpm));

  let audioCtx = null;
  let masterGain = null;
  let volumeLevel = Math.min(1, Math.max(0, Number(volume) || 0));
  let mutedFlag = muted === true;
  let playing = false;
  let schedulerTimer = null;
  /** Scheduled but not yet consumed by the visual loop: [{ beat, time }]. */
  const pending = [];

  function applyMasterGain() {
    if (masterGain) masterGain.gain.value = mutedFlag ? 0 : volumeLevel;
  }

  /**
   * Create/resume the AudioContext. MUST be called from a user gesture
   * (iOS hard requirement — autoplay policy). Safe to call whenever.
   * @returns {Promise<'running'|'suspended'|'unsupported'>}
   */
  async function ensureAudio() {
    if (!audioCtx) {
      const Ctx = window.AudioContext ?? window.webkitAudioContext;
      if (!Ctx) return 'unsupported';
      audioCtx = new Ctx();
      masterGain = audioCtx.createGain();
      applyMasterGain();
      masterGain.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') {
      try {
        await audioCtx.resume();
      } catch {
        // Autoplay policy / OS-level block: caller shows the hint.
      }
    }
    return audioCtx.state;
  }

  /**
   * One click: sine burst with an exponential decay envelope (exponential
   * ramp needs a strictly positive target — hence 0.0001, not 0).
   */
  function scheduleClick(beat, time) {
    if (mutedFlag) return; // mute = visual only
    const accent = beat === 0; // beat-clock emits 0-based beats; 0 is bar start
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = accent ? ACCENT_HZ : CLICK_HZ;
    gain.gain.setValueAtTime(volumeLevel * (accent ? ACCENT_LEVEL : CLICK_LEVEL), time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + (accent ? ACCENT_DECAY_SEC : CLICK_DECAY_SEC));
    osc.connect(gain);
    gain.connect(masterGain);
    osc.start(time);
    osc.stop(time + 0.12);
  }

  function scheduleWindow() {
    const horizon = audioCtx.currentTime + (document.hidden ? 2 : LOOKAHEAD_SEC);
    for (const { beat, time } of clock.advance(horizon)) {
      scheduleClick(beat, time);
      pending.push({ beat, time });
    }
  }

  function scheduleLoop() {
    if (!playing) return;
    scheduleWindow();
    schedulerTimer = setTimeout(scheduleLoop, SCHEDULER_INTERVAL_MS);
  }

  /**
   * Start playing. `leadInSec` gives the visual loop breathing room before
   * beat 1 (otherwise beat 1 can already be due when the loop spins up).
   * @returns {Promise<'running'|'suspended'|'unsupported'>} — anything but
   * 'running' means the caller must show the audio hint; nothing plays.
   */
  async function start({ leadInSec = 0.06 } = {}) {
    const state = await ensureAudio();
    if (state !== 'running') return state;
    if (playing) return 'running';
    clock.start(audioCtx.currentTime + leadInSec);
    playing = true;
    scheduleWindow();
    scheduleLoop();
    return 'running';
  }

  function stop() {
    clock.stop();
    playing = false;
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
    pending.length = 0; // nothing visual is pending for a stopped clock
  }

  /**
   * All beats whose audio time has passed, consumed once, so every beat
   * flashes the visuals exactly once regardless of rAF jitter.
   */
  function takeDueBeats() {
    if (!audioCtx) return [];
    const now = audioCtx.currentTime;
    const due = [];
    let i = 0;
    while (i < pending.length && pending[i].time <= now) {
      due.push(pending[i]);
      i++;
    }
    if (i > 0) pending.splice(0, i);
    return due;
  }

  function setBpm(value) {
    clock.setBpm(clampBpm(value));
  }

  function setBpmRelative(delta) {
    clock.setBpm(clampBpm(clock.getBpm() + delta));
  }

  function getBpm() {
    return clock.getBpm();
  }

  function setVolume(value) {
    volumeLevel = Math.min(1, Math.max(0, Number(value) || 0));
    applyMasterGain();
  }

  function setMuted(muted) {
    mutedFlag = muted === true;
    applyMasterGain();
  }

  function isPlaying() {
    return playing;
  }

  return {
    start,
    stop,
    ensureAudio,
    takeDueBeats,
    setBpm,
    setBpmRelative,
    getBpm,
    setVolume,
    setMuted,
    isPlaying,
  };
}
