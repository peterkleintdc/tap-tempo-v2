/**
 * Pure beat-scheduling math for the metronome — no DOM, no Web Audio.
 *
 * The metronome engine (js/metronome.js) owns the REAL audio clock; this
 * module only models WHAT a scheduler must do over a virtual monotonic
 * clock (seconds). That separation is what makes the tricky parts — live
 * tempo changes, bar wrap-around, stop/restart semantics — unit-testable
 * with plain numbers (see tests/metronome.test.js).
 *
 * Semantics (deliberate, documented — keep them):
 * - `advance(untilSec)` schedules every beat whose time lies in
 *   [nextTime, untilSec] and moves `nextTime` forward per beat. Committed
 *   beats NEVER move, and neither does the already-positioned next one:
 *   a setBpm() between advances leaves the next beat's TIME where it is
 *   and applies the new interval from the beat after it. In the real
 *   engine, beats are committed a lookahead window (~0.12 s) before
 *   sounding, so a live tempo change reaches the audible stream within
 *   ~0.12 s WITHOUT restarting or glitching the already-queued clicks.
 * - `stop()` then `start()`: the beat counter resets to beat 1. A
 *   metronome that resumes mid-bar is more confusing than one that
 *   restarts from the top.
 */

/** Seconds one beat occupies at `bpm`. The single tempo→time conversion. */
export function secondsPerBeat(bpm) {
  return 60 / bpm;
}

/**
 * @param {{ beatsPerBar?: number, bpm?: number }} options
 */
export function createBeatClock({ beatsPerBar = 4, bpm = 120 } = {}) {
  let barLength = Math.max(1, Math.round(beatsPerBar));
  let currentBpm = bpm;
  let playing = false;
  /** Audio time of the NEXT beat. Fixed when scheduled — never re-derived. */
  let nextTimeSec = 0;
  /** Index of the next beat (0-based; 0 is the accented bar-start beat). */
  let nextBeat = 0;

  function validateTempo(value) {
    // Defensive: a zero/negative/NaN bpm would stall scheduling (the
    // while-loop waits forever for the next beat) — reject silently, the
    // engine already clamps through clampBpm().
    if (!Number.isFinite(value) || value <= 0) return false;
    return true;
  }

  function setBpm(value) {
    if (validateTempo(value)) currentBpm = value;
  }

  function getBpm() {
    return currentBpm;
  }

  /** Parameter, not UI: the app is 4/4-only today (spec). */
  function setBeatsPerBar(n) {
    barLength = Math.max(1, Math.round(Number(n)) || 4);
  }

  /**
   * (Re)start scheduling at `nowSec`. `nowSec` is the time of BEAT 1 —
   * callers pass `audioClock.now() + leadIn` when they need breathing room.
   */
  function start(nowSec) {
    playing = true;
    nextBeat = 0;
    nextTimeSec = nowSec;
  }

  function stop() {
    playing = false;
  }

  function isPlaying() {
    return playing;
  }

  /**
   * Emit + schedule all beats up to `untilSec` (exclusive of beats after
   * it). Returns [{ beat, time }] so the engine can hand each committed
   * beat to BOTH the audio graph and the visual queue at the same instant.
   */
  function advance(untilSec) {
    const due = [];
    while (playing && nextTimeSec <= untilSec) {
      due.push({ beat: nextBeat, time: nextTimeSec });
      nextBeat = (nextBeat + 1) % barLength;
      nextTimeSec += secondsPerBeat(currentBpm);
    }
    return due;
  }

  return { start, stop, advance, setBpm, getBpm, setBeatsPerBar, isPlaying };
}
