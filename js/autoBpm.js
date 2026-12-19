/**
 * autoBpm.js — automatic tempo from the microphone.
 *
 * The ONLY module that knows the analysis library (realtime-bpm-analyzer,
 * pinned to 6.3.1 from jsDelivr — the exact setup the auto-bpm-test page
 * validated in its mode A/B). The rest of the app sees a small interface,
 * built so a future native audio engine (Android/iOS app shells) can be
 * swapped in without touching any caller:
 *
 *   const auto = createAutoBpm();
 *   auto.on('reading', ({ bpm, bpmExact, confidence, candidates }) => {});
 *   auto.on('locked',  (reading) => {});   // engine flipped to 'locked'
 *   auto.on('status',  ({ status, reason, progress }) => {});
 *   auto.on('error',   ({ kind, message, fatal }) => {});
 *   await auto.start();   // mic + AudioContext open INSIDE the caller's gesture
 *   auto.stop();          // releases every track + closes the context
 *   auto.isRunning();
 *
 * Statuses mirror the engine's states: 'listening' (no reading yet),
 * 'settling' (readings not agreed), 'locked' (agreed), 'off' (not running).
 *
 * Rules carried over from the validated test page — they are load-bearing:
 * - getUserMedia with echoCancellation / noiseSuppression / autoGainControl
 *   OFF: the "voice mode" processors destroy the drum transients we need.
 * - `liveInput: track` — the analyzer then follows the mic track's clock,
 *   so dropped audio does not inflate the tempo.
 * - Analyzer options stay at LIBRARY DEFAULTS on purpose (tempogram engine
 *   over 90–180 BPM): a custom tempoRange nulls out the calibrated
 *   confidence.
 * - The mic source is NEVER connected to the destination (audio feedback).
 * - stop() halts the analyzer, stops ALL stream tracks (the browser keeps
 *   the mic open and its recording indicator lit otherwise) and closes the
 *   AudioContext. A fresh start() rebuilds everything — stop() is final.
 */

/** Pinned exactly as on the validated test page — never float the version. */
export const AUTO_LIB_URL =
  'https://cdn.jsdelivr.net/npm/realtime-bpm-analyzer@6.3.1/dist/index.esm.js';

/**
 * When — after this much listening — the engine has neither read a tempo
 * nor heard a single kick, the room is genuinely too quiet: say so, once.
 * Same threshold the test page used (4 s engine warm-up plus margin).
 */
const WEAK_SIGNAL_AFTER_MS = 15_000;

/** An Error with our error contract attached (kind + fatal flag). */
function fail(kind, message, { fatal = true } = {}) {
  const error = new Error(message);
  error.kind = kind;
  error.fatal = fatal;
  return error;
}

export function createAutoBpm() {
  const listeners = new Set();
  let libPromise = null;
  let analyzer = null;
  let stream = null;
  let audioContext = null;
  let running = false;
  let starting = false;
  let startCancelled = false;
  let startedAt = 0;
  /** Have any reading / any kick arrived this run? (weak-signal decision) */
  const heard = { reading: false, kick: false };
  let weakTimer = null;
  let weakEmitted = false;

  /**
   * Subscribe to 'reading' | 'locked' | 'status' | 'error'.
   * Registered before start(), so no event is ever missed. A throwing
   * listener is skipped, never allowed to tear the engine down.
   */
  function on(type, handler) {
    listeners.add({ type, handler });
  }

  function emit(type, detail) {
    for (const entry of listeners) {
      if (entry.type !== type) continue;
      try {
        entry.handler(detail);
      } catch {
        /* one bad listener must not stop the others */
      }
    }
  }

  /** Dynamic import (not static) so a CDN failure becomes an explainable error. */
  function loadLibrary() {
    if (!libPromise) {
      libPromise = import(AUTO_LIB_URL);
    }
    return libPromise;
  }

  /** Map a DOM/getUserMedia error name to our stable error kinds. */
  function classifyError(error) {
    switch (error && error.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'permission';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'no-mic';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'mic-busy';
      default:
        return 'other';
    }
  }

  /** Release absolutely everything a start() opened — in the proven order. */
  function teardown() {
    clearInterval(weakTimer);
    weakTimer = null;
    const deadAnalyzer = analyzer;
    const deadStream = stream;
    const deadContext = audioContext;
    analyzer = null;
    stream = null;
    audioContext = null;
    running = false;
    // stop() is final by design — the next start creates a fresh analyzer.
    try {
      deadAnalyzer?.stop();
    } catch {
      /* already dead; nothing to save */
    }
    // The browser keeps the mic open (recording indicator lit) until every
    // track is stopped; close() alone does NOT release it.
    deadStream?.getTracks().forEach((track) => track.stop());
    void deadContext?.close().catch(() => {});
  }

  /**
   * The weak-room hint: only bother the user when, well after the engine's
   * warm-up, neither a reading nor a single kick has arrived — i.e. the
   * analysis genuinely receives nothing usable. Once per run.
   */
  function startWeakWatch() {
    weakEmitted = false;
    heard.reading = false;
    heard.kick = false;
    startedAt = performance.now();
    clearInterval(weakTimer);
    weakTimer = setInterval(() => {
      if (!running || heard.reading || heard.kick || weakEmitted) return;
      if (performance.now() - startedAt < WEAK_SIGNAL_AFTER_MS) return;
      weakEmitted = true;
      emit('error', {
        kind: 'weak',
        fatal: false,
        message:
          'The microphone hears almost nothing. Move closer to the instrument or speaker, or turn the volume up — no reading will come from sound this weak.',
      });
    }, 1000);
  }

  /**
   * Open the mic and start the analysis. MUST be called from a user
   * gesture (the AudioContext creation/resume and the mic both belong to
   * it). Resolves AFTER the engine is live; a rejected outcome comes back
   * as { ok: false, error } (also emitted on 'error') — start() never
   * throws of itself.
   */
  async function start() {
    if (running || starting) {
      return { ok: false, error: { kind: 'starting', fatal: false, message: 'Already running or starting.' } };
    }
    starting = true;
    startCancelled = false;
    const checkCancelled = () => {
      if (startCancelled) throw new Error('Microphone start cancelled');
    };
    try {
      // 1. Library (usually already cached by a previous start).
      let createRealtimeBpmAnalyzer;
      try {
        ({ createRealtimeBpmAnalyzer } = await loadLibrary());
      } catch {
        libPromise = null; // a failed import must be retryable on the next press
        throw fail(
          'library',
          'Could not load the tempo library from the CDN (jsDelivr). Check the internet connection and try again.',
        );
      }

      checkCancelled();
      // 2. The mic, with all "voice mode" processing explicitly off.
      if (!navigator.mediaDevices?.getUserMedia) {
        throw fail(
          'insecure',
          'Microphone access needs a secure context — HTTPS (GitHub Pages) or localhost.',
        );
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      checkCancelled();
      const [track] = stream.getAudioTracks();

      // 3. AudioContext created AND resumed inside this gesture (autoplay
      //    policy). Default sample rate, exactly like the validated mode A.
      const Ctx = window.AudioContext ?? window.webkitAudioContext;
      if (!Ctx) {
        throw fail('other', 'Web Audio is not available in this browser.');
      }
      audioContext = new Ctx();
      await audioContext.resume().catch(() => {});
      checkCancelled();

      // 4. The analyzer at library defaults; liveInput follows the track.
      analyzer = await createRealtimeBpmAnalyzer(audioContext, { liveInput: track });
      checkCancelled();

      // 5. Graph: mic → analyzer input. NO connect to destination.
      audioContext.createMediaStreamSource(stream).connect(analyzer.input);

      // 6. Engine events → our small contract.
      analyzer.on('reading', (reading) => {
        heard.reading = true;
        emit('reading', {
          bpm: reading.bpm,
          bpmExact: reading.bpmExact,
          confidence: reading.confidence,
          candidates: Array.from(reading.candidates ?? []),
        });
      });
      analyzer.on('kick', () => {
        heard.kick = true;
      });
      analyzer.on('statechange', ({ to, reason }) => {
        emit('status', {
          status: to.status,
          reason: reason ?? '',
          progress: typeof to.progress === 'number' ? to.progress : null,
        });
        if (to.status === 'locked' && to.reading) emit('locked', to.reading);
      });
      analyzer.on('error', ({ name, message }) => {
        // Non-fatal analysis slips surface, but do not tear the run down.
        emit('error', { kind: 'analysis', fatal: false, message: `Analysis issue (${name}): ${message}` });
      });

      running = true;
      emit('status', { status: 'listening', reason: 'started', progress: 0 });
      startWeakWatch();
      return { ok: true };
    } catch (error) {
      teardown(); // release whatever those steps already opened
      if (startCancelled) return { ok: false };
      // The user-facing text comes from the kind's table when one exists
      // (all English strings in one place); anything the engine threw raw
      // is shown as-is, as a last resort.
      const kind = error && error.kind ? error.kind : classifyError(error);
      const message =
        AUTO_ERROR_MESSAGES[kind] ??
        (error instanceof Error ? error.message : 'Could not start the microphone analysis.');
      emit('error', { kind, fatal: fatalKind(kind), message });
      return { ok: false, error: { kind, fatal: fatalKind(kind), message } };
    } finally {
      starting = false;
    }
  }

  /** Stop and release the mic completely. Safe to call any time. */
  function stop() {
    startCancelled = starting;
    teardown();
    emit('status', { status: 'stopped', reason: 'stopped', progress: null });
  }

  function isRunning() {
    return running;
  }

  function isStarting() {
    return starting;
  }

  return { start, stop, isRunning, isStarting, on };
}

/** Fatal = the run is over; non-fatal = the run continues. */
function fatalKind(kind) {
  return kind !== 'weak' && kind !== 'analysis';
}

/**
 * The error strings the UI shows, owned here next to the kinds that
 * produce them (plain English; the caller only displays them).
 */
export const AUTO_ERROR_MESSAGES = {
  permission:
    'Microphone access was denied. Allow the microphone for this site (the padlock icon in the address bar, or the browser site settings) and try again.',
  'no-mic':
    'No microphone found. Connect or select one and try again.',
  'mic-busy':
    'The microphone could not start. Close other apps that use it and try again.',
  library:
    'Could not load the tempo library from the CDN (jsDelivr). Check the internet connection and try again.',
  insecure:
    'Microphone access needs a secure context — HTTPS (GitHub Pages) or localhost.',
};
