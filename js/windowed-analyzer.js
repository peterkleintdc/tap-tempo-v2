/**
 * windowed-analyzer.js — reusable building blocks for ROLLING-WINDOW offline
 * BPM analysis. Zero DOM, zero library imports: capture, buffering,
 * scheduling and the analysis function itself are wired together by the
 * caller (injection keeps this testable in Node and lets production AUTO
 * reuse it unchanged later).
 *
 * Why this exists (iPad 5 %-high experiment): the library's offline
 * analyzeFullBuffer returns the correct tempo (120.05 @ 120 reference) on
 * the SAME audio where its realtime path reads ~126. Running that offline
 * function over the newest 10 s every 2 s isolates whether the error lives
 * in the realtime analysis or in the audio itself.
 */

/**
 * Fixed-capacity contiguous ring buffer for Float32 sample data.
 *
 * write() is designed for the hot path: one or two set() copies per chunk
 * (device quanta arrive as 128–2048 frames; ANY block size works because
 * the ring is cursor based, not quantum based), no per-sample allocations.
 * readWindow() assembles the newest N samples in chronological order into a
 * caller-supplied array — allocations belong there, off the audio thread.
 *
 * @param {number} capacity  max samples held (e.g. 10 s × sampleRate)
 */
export function createRingBuffer(capacity) {
  if (!Number.isFinite(capacity) || capacity <= 0) {
    throw new RangeError(`ring capacity must be > 0, got ${capacity}`);
  }
  const data = new Float32Array(capacity);
  let writeCursor = 0; // next write position (wraps)
  let totalWritten = 0; // lifetime counter — also the fill/timestamp anchor

  return {
    capacity,

    /** Append any-size chunk; wraps internally. Returns nothing (cheap). */
    write(chunk) {
      let i = 0;
      while (i < chunk.length) {
        const n = Math.min(capacity - writeCursor, chunk.length - i);
        data.set(chunk.subarray(i, i + n), writeCursor);
        writeCursor = (writeCursor + n) % capacity;
        totalWritten += n;
        i += n;
      }
    },

    /** Samples currently held: min(totalWritten, capacity). */
    filled() {
      return Math.min(totalWritten, capacity);
    },

    /** Lifetime written count — diagnostics use it against wall time. */
    totalWritten() {
      return totalWritten;
    },

    /**
     * Copy the newest `out.length` samples into `out` (chronological).
     * Returns the number of valid frames copied (= min(filled, out.length)).
     */
    readWindow(out) {
      const have = Math.min(totalWritten, capacity);
      const n = Math.min(have, out.length);
      if (n === 0) return 0;
      // Skip the oldest (have - n) samples, then copy across the wrap.
      const oldest = totalWritten - n; // index in lifetime stream
      let src = oldest % capacity;
      let first = Math.min(capacity - src, n);
      out.set(data.subarray(src, src + first), 0);
      if (first < n) {
        out.set(data.subarray(0, n - first), first);
        first = n;
      }
      return n;
    },
  };
}

/**
 * Non-overlapping windowed analysis scheduler.
 *
 * Every `intervalMs` one analysis of the caller's snapshot may start; while
 * one is running, due windows are COUNTED as skipped, never queued — a long
 * analysis must not accumulate jobs or shift the cadence indefinitely.
 * `getSnapshot` returning null means "buffer still filling": not an error,
 * simply no window yet (not counted as skipped).
 *
 * @param {{
 *   intervalMs?: number,
 *   getSnapshot: () => Float32Array | null,
 *   analyze: (snapshot: Float32Array) => Promise<object | null>,
 *   onResult?: (result: {
 *     reading: object | null,
 *     executionMs: number,
 *   }) => void,
 *   onError?: (error: unknown, executionMs: number) => void,
 * }} options
 */
export function createWindowedAnalyzer({
  intervalMs = 2000,
  getSnapshot,
  analyze,
  onResult,
  onError,
} = {}) {
  if (typeof getSnapshot !== 'function' || typeof analyze !== 'function') {
    throw new TypeError('createWindowedAnalyzer needs getSnapshot and analyze functions');
  }
  let busy = false;
  let nextDueAt = null;      // performance.now() anchor, set at first tick
  let completed = 0;
  let skipped = 0;
  let lastExecutionMs = null;
  let executionTotalMs = 0;

  return {
    intervalMs,
    get busy() { return busy; },
    get completed() { return completed; },
    get skipped() { return skipped; },
    get lastExecutionMs() { return lastExecutionMs; },
    get averageExecutionMs() { return completed > 0 ? executionTotalMs / completed : null; },

    /** Drive from a timer (≥ ~100 ms cadence; cadence ≠ analysis cadence). */
    tick(now = performance.now()) {
      if (busy) return;
      if (nextDueAt == null) nextDueAt = now;
      if (now - nextDueAt < intervalMs) return;
      nextDueAt = now + intervalMs;
      const snapshot = getSnapshot();
      if (snapshot == null) return; // buffer still filling — not a skip
      busy = true;
      // Execution time and overrun accounting always use the REAL wall
      // clock, independent of the (testable, synthetic) scheduling clock.
      const jobStartWall = performance.now();
      Promise.resolve()
        .then(() => analyze(snapshot))
        .then((reading) => {
          const executionMs = performance.now() - jobStartWall;
          completed += 1;
          lastExecutionMs = executionMs;
          executionTotalMs += executionMs;
          onResult?.({ reading, executionMs });
        })
        .catch((error) => {
          const executionMs = performance.now() - jobStartWall;
          onResult?.({ reading: null, executionMs });
          onError?.(error, executionMs);
        })
        .finally(() => {
          busy = false;
          // The slot(s) this long job swallowed: the running slot is not a
          // miss, every FULL interval elapsed during it is. Never queued.
          const overrunS = (performance.now() - jobStartWall) / 1000;
          skipped += Math.max(0, Math.floor(overrunS / (intervalMs / 1000)) - 1);
        });
    },
  };
}
