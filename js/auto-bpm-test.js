/**
 * auto-bpm-test.js — standalone technical experiment, NOT part of the app.
 *
 * Purpose: measure how well realtime-bpm-analyzer finds the tempo of a live
 * band from a microphone in a rehearsal room, with reference-BPM deviation
 * classification, a human tap-track and a CSV log. The app itself only gained
 * one discreet link from index.html.
 *
 * Library: realtime-bpm-analyzer@6.3.1, exact version pinned, as ONE ESM
 * file from jsDelivr. A plain CDN import works without a build step because
 * the npm ESM build embeds its AudioWorklet processor as a string and
 * registers it from a Blob URL internally (verified in dist/index.esm.js),
 * so no second file needs to be served.
 *
 * Rules this page follows (mirrors the app's audio conventions):
 *  - AudioContext created AND resumed inside the click handler (autoplay policy).
 *  - getUserMedia with echoCancellation/noiseSuppression/autoGainControl off —
 *    the "voice mode" processors destroy the drum transients we depend on.
 *  - NEVER source.connect(destination): mic → analyzer only (feedback loop).
 *  - Stoppa stops the analyzer, ALL stream tracks (browser keeps the mic open
 *    otherwise) and closes the AudioContext.
 *  - Tap timestamps come from performance.now() only; the wall clock is used
 *    exclusively for human-readable CSV timestamps, never for tempo math.
 */

import { computeBpm, median } from './tempo.js';
import { createRingBuffer, createWindowedAnalyzer } from './windowed-analyzer.js';

const LIB_URL = 'https://cdn.jsdelivr.net/npm/realtime-bpm-analyzer@6.3.1/dist/index.esm.js';

/** Tap window identical to the main app's engine defaults (see tempo.js). */
const TAP_OPTIONS = { windowIntervals: 8, outlierRatio: 0.3 };

/**
 * Kick-clock window (mode E): median over the last 12 kick intervals, same
 * pure maths (computeBpm) and outlier ratio as the tap path — per spec
 * 8–16 intervals; 12 sits in the middle.
 */
const KICK_OPTIONS = { windowIntervals: 12, outlierRatio: 0.3 };

/** Classification per spec: Rätt ±2, Nära ±5, then half/double aliases, else Fel. */
const RIGHT_TOLERANCE = 2;
const NEAR_TOLERANCE = 5;

/** Auto-vs-tap alias flags (auto ≈ 2× tap / ½× tap) are judged within ±10 % of the ratio. */
const ALIAS_TOLERANCE = 0.1;

/**
 * Activity meter: driven by the LIBRARY's own observations, not by a parallel
 * AnalyserNode. Chromium can deliver zero frames to a plain MediaStream→Analyser
 * tap for many seconds (seen in headless: 12 s of zeros while the analyzer's
 * liveInput path already reported readings) — a per-meter node would mislead.
 * Kicks (`kick` event: { contextTime, strength }) express what the analyzer
 * actually hears, which is the thing this experiment is judging.
 */
const ACTIVITY_WINDOW_S = 5;
/** Full activity bar at this many kicks per second. */
const ACTIVITY_BAR_MAX_KPS = 4;
/** Only warn about a weak room after the engine's 4 s warm-up plus margin. */
const WEAK_SIGNAL_AFTER_MS = 15000;
/** UI log list grows unbounded otherwise; the CSV keeps every row regardless. */
const LOG_LIST_MAX = 40;

const STATUS_LABELS = {
  listening: 'Lyssnar',
  settling: 'Stabiliserar',
  locked: 'Låst',
  stopped: 'Stoppad',
};

const REASON_LABELS = {
  'audio-lost': 'tappat ljud',
  'tempo-changed': 'tempobyte',
  'pulse-lost': 'tappade pulsen',
  'reset': 'återställd',
  'locked': 'låst',
  'first-reading': 'första läsning',
  'first-lock': 'första låsning',
};

const RELATION_LABELS = {
  top: 'topp',
  half: 'halv takt',
  double: 'dubbel takt',
  other: 'annan',
};

/**
 * AudioWorklet that counts delivered mic samples. Runs as a PARALLEL tap on
 * the source: it never feeds the analyzer, it only measures. This is the
 * instrument behind the "klockkvot" diagnosis row (received samples vs
 * real time, per performance.now) — the iPad hypothesis says a plain
 * AnalyserNode tap can starve, but an active worklet is scheduled every
 * quantum, so the count is trustworthy.
 */
const SAMPLE_COUNTER_WORKLET = `
class SampleCounter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.batch = 0;
    this.batchCalls = 0;
    this.zc = 0;
    this.amp = 0;
    this.prev = 0;
    this.hasPrev = false;
  }
  process(inputs) {
    this.batchCalls++;
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length) {
      this.batch += channel.length;
      for (let i = 0; i < channel.length; i++) {
        const v = channel[i];
        const a = v < 0 ? -v : v;
        if (a > this.amp) this.amp = a;
        if (this.hasPrev && ((v >= 0 && this.prev < 0) || (v < 0 && this.prev >= 0))) this.zc++;
        this.prev = v;
        this.hasPrev = true;
      }
      if (this.batch >= sampleRate) {
        this.port.postMessage({ n: this.batch, calls: this.batchCalls, zc: this.zc, amp: this.amp });
        this.batch = 0;
        this.batchCalls = 0;
        this.zc = 0;
        this.amp = 0;
      }
    }
    return true;
  }
}
registerProcessor('sample-counter', SampleCounter);
`;
// Created once at module load; added to each new AudioContext.
const counterModuleUrl = URL.createObjectURL(
  new Blob([SAMPLE_COUNTER_WORKLET], { type: 'application/javascript' }));

/**
 * Mode R recorder: collects RAW samples and nothing else — no analysis, no
 * reporting during the capture. The main thread asks for 'start'/'finish';
 * 'finish' assembles one big Float32Array and TRANSFERS it back together
 * with the process()-call count, so the main thread can judge delivery
 * completeness (frames vs wall time) and scheduler regularity (calls vs
 * sampleRate/128 per second) over the exact captured span.
 */
const RAW_RECORDER_WORKLET = `
class RawRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunks = [];
    this.frames = 0;
    this.calls = 0;
    this.collecting = false;
    this.port.onmessage = (e) => {
      if (e.data === 'start') {
        this.chunks = [];
        this.frames = 0;
        this.calls = 0;
        this.collecting = true;
      } else if (e.data === 'finish') {
        this.collecting = false;
        const out = new Float32Array(this.frames);
        let offset = 0;
        for (let i = 0; i < this.chunks.length; i++) {
          out.set(this.chunks[i], offset);
          offset += this.chunks[i].length;
        }
        this.port.postMessage(
          { frames: out.length, calls: this.calls, samples: out },
          [out.buffer]);
        this.chunks = [];
      }
    };
  }
  process(inputs) {
    this.calls++;
    const channel = inputs[0] && inputs[0][0];
    if (this.collecting && channel && channel.length) {
      // Copy: the worklet reuses its input arrays between calls.
      this.chunks.push(new Float32Array(channel));
      this.frames += channel.length;
    }
    return true; // output left unconnected — the node stays alive regardless
  }
}
registerProcessor('raw-recorder', RawRecorder);
`;
const recorderModuleUrl = URL.createObjectURL(
  new Blob([RAW_RECORDER_WORKLET], { type: 'application/javascript' }));

/**
 * Mode G window-capture: streams raw mic samples to the main thread in
 * ~2048-frame batches so a main-thread ring buffer can hold the last 10 s.
 * The staging buffer is allocated ONCE per capture and reused: postMessage
 * serializes (clones) at call time, so overwriting it afterwards is safe —
 * the audio callback does no per-sample allocations.
 */
const WINDOW_RECORDER_WORKLET = `
class WindowRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.staging = new Float32Array(2048); // ~43 ms at 48 kHz
    this.fill = 0;
    this.frames = 0;
    this.calls = 0;
    this.collecting = false;
    this.port.onmessage = (e) => {
      if (e.data === 'start') {
        this.fill = 0;
        this.frames = 0;
        this.calls = 0;
        this.collecting = true;
      } else if (e.data === 'stop') {
        this.collecting = false;
      }
    };
  }
  process(inputs) {
    this.calls++;
    const channel = inputs[0] && inputs[0][0];
    if (this.collecting && channel && channel.length) {
      let i = 0;
      while (i < channel.length) {
        const space = this.staging.length - this.fill;
        const n = Math.min(space, channel.length - i);
        this.staging.set(channel.subarray(i, i + n), this.fill);
        this.fill += n;
        i += n;
        this.frames += n;
        if (this.fill === this.staging.length) {
          // postMessage clones at call time — staging is reusable right after.
          this.port.postMessage({ n: this.fill, samples: this.staging, frames: this.frames, calls: this.calls });
          this.fill = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('window-recorder', WindowRecorder);
`;
const windowRecorderModuleUrl = URL.createObjectURL(
  new Blob([WINDOW_RECORDER_WORKLET], { type: 'application/javascript' }));

const CSV_COLUMNS = [
  'timestamp', 'session', 'mode',
  'bpm', 'bpm_exact', 'confidence', 'candidates',
  'ref_bpm', 'dev_bpm', 'classification',
  'tap_bpm', 'kick_bpm', 'scaled_bpm',
  'clock_q', 'kicks_5s',
  'ctx_time_ratio', 'audio_time_ratio', 'tone_hz',
  'ctx_rate', 'track_rate', 'base_latency', 'output_latency',
  'elapsed_s', 'status', 'reason', 'tap_vs_auto', 'note',
];

const $ = (id) => document.getElementById(id);

const ui = {
  statusChip: $('status-chip'),
  modeChip: $('mode-chip'),
  statusReason: $('status-reason'),
  engineName: $('engine-name'),
  modeSelect: $('mode-select'),
  diagMode: $('diag-mode'),
  diagClock: $('diag-clock'),
  diagCtxtime: $('diag-ctxtime'),
  diagAudiotime: $('diag-audiotime'),
  diagTone: $('diag-tone'),
  diagCtx: $('diag-ctx'),
  diagTrack: $('diag-track'),
  diagLiveInput: $('diag-liveinput'),
  diagLatency: $('diag-latency'),
  diagGraph: $('diag-graph'),
  diagUa: $('diag-ua'),
  diagProcess: $('diag-process'),
  winOldBpm: $('win-old-bpm'),
  winNewBpm: $('win-new-bpm'),
  winDiff: $('win-diff'),
  winConf: $('win-conf'),
  winRate: $('win-rate'),
  winBuffer: $('win-buffer'),
  winExec: $('win-exec'),
  winDiag: $('win-diag'),
  recButton: $('rec-button'),
  recAbort: $('rec-abort'),
  recSamples: $('rec-samples'),
  recExpected: $('rec-expected'),
  recQuotient: $('rec-quotient'),
  recCalls: $('rec-calls'),
  recCallsExp: $('rec-calls-exp'),
  recCallsRate: $('rec-calls-rate'),
  recStatus: $('rec-status'),
  recBpm: $('rec-bpm'),
  recConf: $('rec-conf'),
  recCandidates: $('rec-candidates'),
  recPlay: $('rec-play'),
  recWav: $('rec-wav'),
  progressBar: $('progress-bar'),
  elapsed: $('elapsed'),
  tFirst: $('t-first'),
  tLock: $('t-lock'),
  activityBar: $('activity-bar'),
  activityValue: $('activity-value'),
  autoBpm: $('auto-bpm'),
  confidence: $('confidence'),
  cardAuto: $('card-auto'),
  cardKick: $('card-kick'),
  cardScaled: $('card-scaled'),
  kickBpm: $('kick-bpm'),
  kickSub: $('kick-sub'),
  scaledBpm: $('scaled-bpm'),
  scaledSub: $('scaled-sub'),
  tapBpm: $('tap-bpm'),
  tapAlias: $('tap-alias'),
  candidates: $('candidates'),
  refBpm: $('ref-bpm'),
  refClear: $('ref-clear'),
  deviation: $('deviation'),
  devLabel: $('dev-label'),
  classification: $('classification'),
  tapButton: $('tap-button'),
  tapReset: $('tap-reset'),
  note: $('note'),
  startButton: $('start-button'),
  stopButton: $('stop-button'),
  message: $('message'),
  // Tone-test card (standalone mic session, independent of Start/Stoppa).
  toneExpected: $('tone-expected'),
  toneMeasure: $('tone-measure'),
  toneStop: $('tone-stop'),
  toneMedian: $('tone-median'),
  toneLast: $('tone-last'),
  toneQuota: $('tone-quota'),
  toneMeta: $('tone-meta'),
  logCount: $('log-count'),
  csvButton: $('csv-button'),
  logClear: $('log-clear'),
  logList: $('log-list'),
};

/** Everything that must survive a Start→Stop cycle or describe the current run. */
const state = {
  session: 0,
  running: false,
  settingUp: false,
  analyzer: null,
  audioContext: null,
  stream: null,
  timer: null,
  kicks: [],           // audio-clock contextTimes of kicks in the current window
  lastKickStrength: null,
  readingTimes: [],    // performance.now() stamps, for the readings/s rate
  mode: 'A',
  // Filled at start: { mode, ctxRate, trackRate, trackSettings, liveInput, sampleRateOptionApplied }
  diagnosis: null,
  clock: { startPerf: null, lastPost: null, totalSamples: 0,
           quotient: null, quotientTotal: null, workletOk: false },
  // Läge G: ring + windowed analyzer (mode G only; isolated from R/ton).
  window: { ring: null, analyzer: null, stats: { frames: 0, calls: 0 },
            startedAt: 0, last: null },
  // Tid-kedjan: alla länkar i ljudets tidsberäkning, var och en × verklig tid.
  chain: { ctxAnchor: null, ctxAnchorPerf: null, ctxRatio: null,
           audioBase: null, audioBasePerf: null, maxTo: 0,
           audioRatio: null, toneEma: null, procRate: null },
  startedAt: 0,   // performance.now() at session start
  firstReading: 0, // ms offset of the first reading (0 = none yet)
  firstLock: 0,   // ms offset of the first lock (0 = none yet)
  status: '—',
  reason: '',
  progress: 0,
  reading: null,  // last reading { bpm, bpmExact, confidence, candidates, engine }
  taps: [],
  kickStamps: [],      // performance.now() receipt stamps of each kick (mode E)
  lastKickBpm: null,   // median-computed BPM from those stamps
  lastScaledBpm: null, // library bpm × measured klockkvot (mode F)
  logs: [],
};

/* ------------------------------------------------------------------ math */

/**
 * Classify `bpm` against the known `ref` tempo. Alias checks run against
 * half/double so a folded reading (the lib stays within 90–180) is reported
 * as the alias it is instead of "Fel".
 */
function classify(bpm, ref) {
  if (bpm == null || ref == null) return null;
  if (Math.abs(bpm - ref) <= RIGHT_TOLERANCE) return 'Rätt';
  if (Math.abs(bpm - ref) <= NEAR_TOLERANCE) return 'Nära';
  if (Math.abs(bpm - ref / 2) <= NEAR_TOLERANCE) return 'Halv takt';
  if (Math.abs(bpm - ref * 2) <= NEAR_TOLERANCE) return 'Dubbel takt';
  return 'Fel';
}

/** Chip class (colors) per classification, null-safe. */
function classificationClass(value) {
  if (!value) return null;
  if (value === 'Rätt') return 'right';
  if (value === 'Nära') return 'near';
  if (value === 'Halv takt' || value === 'Dubbel takt') return 'alias';
  return 'wrong';
}

/**
 * True when `auto` is within ±ALIAS_TOLERANCE of `ratio × manual` — used to
 * flag auto ≈ 2× tap and auto ≈ ½× tap next to the human tempo.
 */
function isAlias(auto, manual, ratio) {
  if (auto == null || manual == null || manual === 0) return false;
  return Math.abs(auto - manual * ratio) <= manual * ratio * ALIAS_TOLERANCE;
}

function parseRef() {
  const raw = ui.refBpm.value.trim();
  if (raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function currentTapBpm() {
  // Round to one decimal: integers would flap for a human's tapping.
  const raw = computeBpm(state.taps, TAP_OPTIONS);
  return raw == null ? null : Math.round(raw * 10) / 10;
}

/* -------------------------------------------------------------- rendering */

function fmtSeconds(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

function renderStatus() {
  const label = STATUS_LABELS[state.status] ?? state.status;
  ui.statusChip.textContent = label;
  ui.statusChip.classList.remove('status-locked');
  if (state.status === 'locked') ui.statusChip.classList.add('status-locked');
  const reason = REASON_LABELS[state.reason] ?? state.reason;
  ui.statusReason.textContent = reason ? `(${reason})` : '';
  ui.progressBar.style.width = `${Math.round((state.progress ?? 0) * 100)}%`;
}

function renderReading() {
  const reading = state.reading;
  if (!reading) return;
  ui.autoBpm.textContent = reading.bpm != null ? String(reading.bpm) : '—';
  const conf = reading.confidence;
  if (conf == null) {
    ui.confidence.textContent = 'Säkerhet: — (utanför 90–180 eller okänd)';
  } else {
    ui.confidence.textContent = `Säkerhet: ${Math.round(conf * 100)} %`;
  }
  if (reading.engine) ui.engineName.textContent = String(reading.engine);

  ui.candidates.replaceChildren();
  const candidates = reading.candidates ?? [];
  if (candidates.length === 0) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = '—';
    ui.candidates.appendChild(li);
  } else {
    for (const candidate of candidates) {
      const li = document.createElement('li');
      const relation = RELATION_LABELS[candidate.relation] ?? candidate.relation;
      // Half/double get accent borders: the alias question is the point here.
      if (candidate.relation === 'half' || candidate.relation === 'double') {
        li.classList.add(`rel-${candidate.relation}`);
      }
      li.textContent = `${candidate.bpm} `;
      const rel = document.createElement('span');
      rel.className = 'rel';
      rel.textContent = relation;
      li.appendChild(rel);
      ui.candidates.appendChild(li);
    }
  }
  renderDeviation();
  renderTap();
  renderScaledCard();
}

/** Mode E card: BPM built from kick receipt stamps (wall clock, median). */
function renderKickCard() {
  ui.kickBpm.textContent = state.lastKickBpm == null ? '—' : state.lastKickBpm.toFixed(1);
  const stamps = state.kickStamps.length;
  ui.kickSub.textContent = stamps < 3
    ? `att samla kicks (${stamps})…`
    : `median av ${Math.min(stamps - 1, KICK_OPTIONS.windowIntervals)} kickintervall`;
}

/** Mode F card: library BPM scaled by the measured clock quotient. */
function renderScaledCard() {
  const bpm = state.reading?.bpm;
  const q = state.clock.quotientTotal;
  if (bpm != null && q != null) {
    state.lastScaledBpm = Math.round(bpm * q * 10) / 10;
    ui.scaledBpm.textContent = state.lastScaledBpm.toFixed(1);
    ui.scaledSub.textContent = `${bpm} × ${q.toFixed(3)}`;
  } else {
    state.lastScaledBpm = null;
    ui.scaledBpm.textContent = '—';
    ui.scaledSub.textContent = q == null ? 'väntar på klockkvot…' : 'bibliotekets BPM × klockkvot';
  }
}

/** Accent the card that is the current mode's primary BPM source. */
function renderBpmCards() {
  ui.cardAuto.classList.toggle('primary', ['A', 'B', 'C', 'D', 'R'].includes(state.mode));
  ui.cardKick.classList.toggle('primary', state.mode === 'E');
  ui.cardScaled.classList.toggle('primary', state.mode === 'F');
}

/** The BPM the active mode considers primary (drives deviation/CSV grade). */
function activePrimaryBpm() {
  if (state.mode === 'E') return state.lastKickBpm;
  if (state.mode === 'F') return state.lastScaledBpm;
  return state.reading?.bpm ?? null;
}

function renderDeviation() {
  const ref = parseRef();
  const primary = activePrimaryBpm();
  ui.devLabel.textContent =
    `Avvikelse (läge ${state.mode}${state.mode === 'E' ? ', kick' : state.mode === 'F' ? ', skalad' : ''})`;
  if (primary == null || ref == null) {
    ui.deviation.textContent = '—';
    ui.classification.hidden = true;
    return;
  }
  const dev = Math.round((primary - ref) * 10) / 10;
  ui.deviation.textContent = `${dev > 0 ? '+' : ''}${dev} BPM`;
  const value = classify(primary, ref);
  ui.classification.hidden = false;
  ui.classification.textContent = value ?? '';
  ui.classification.className = `chip ${classificationClass(value) ?? ''}`.trim();
}

function renderTap() {
  const tap = currentTapBpm();
  ui.tapBpm.textContent = tap != null ? tap.toFixed(1) : '—';
  const auto = state.reading?.bpm;
  const twoX = isAlias(auto, tap, 2);
  const halfX = isAlias(auto, tap, 0.5);
  if (twoX || halfX) {
    ui.tapAlias.hidden = false;
    // Both flags can't be true at once for sane values; 2× takes precedence.
    ui.tapAlias.textContent = auto != null
      ? `Auto ≈ ${twoX ? '2×' : '½×'} tapp`
      : '';
  } else {
    ui.tapAlias.hidden = true;
    ui.tapAlias.textContent = '';
  }
}

function renderElapsed() {
  if (!state.running) return;
  const t = performance.now() - state.startedAt;
  ui.elapsed.textContent = fmtSeconds(t);
  if (state.firstReading) ui.tFirst.textContent = fmtSeconds(state.firstReading);
  if (state.firstLock) ui.tLock.textContent = fmtSeconds(state.firstLock);
}

/** Kicks within the last ACTIVITY_WINDOW_S seconds, on the audio clock. */
function recentKicks() {
  const ctx = state.audioContext;
  if (!ctx) return [];
  const oldest = ctx.currentTime - ACTIVITY_WINDOW_S;
  return state.kicks.filter((t) => t > oldest);
}

/** Readings within the last ACTIVITY_WINDOW_S seconds (main clock). */
function recentReadingRate() {
  const oldest = performance.now() - ACTIVITY_WINDOW_S * 1000;
  const recent = state.readingTimes.filter((t) => t > oldest);
  return recent.length / ACTIVITY_WINDOW_S;
}

function renderActivity() {
  const kps = recentKicks().length / ACTIVITY_WINDOW_S;
  ui.activityBar.style.width =
    `${Math.min(100, Math.round((kps / ACTIVITY_BAR_MAX_KPS) * 100))}%`;
  const bits = [`${kps.toFixed(1)} kickar/s`, `${recentReadingRate().toFixed(1)} läsningar/s`];
  if (state.lastKickStrength != null) bits.push(`styrka ${state.lastKickStrength.toFixed(2)}`);
  ui.activityValue.textContent = bits.join(' · ');
}

/* --------------------------------------------------------- clock quotient */

/** Sample-counter worklet → main thread: a batch of ~1 s of audio. */
function noteBatch(batch) {
  const clock = state.clock;
  if (!batch || typeof batch.n !== 'number' || batch.n <= 0) return;
  const now = performance.now();
  if (clock.startPerf == null) clock.startPerf = now;
  clock.totalSamples += batch.n;
  // Per-batch instantaneous quotient: this batch took exactly (now − lastPost)
  // of wall time. Smoothed (not a fixed window) — avoids window-alignment
  // jumps, since every batch is ~1 s of audio.
  const dtMs = clock.lastPost == null ? null : now - clock.lastPost;
  clock.lastPost = now;
  const ctxRate = state.diagnosis?.ctxRate;
  if (ctxRate && dtMs > 0) {
    clock.quotient = clock.quotient == null
      ? batch.n / (ctxRate * dtMs / 1000)
      : clock.quotient * 0.6 + (batch.n / (ctxRate * dtMs / 1000)) * 0.4;
  }
  // process()-call rate: the scheduler regularity number (375/s expected at
  // 48 kHz — dropout bursts show up here as dips below the expectation).
  if (typeof batch.calls === 'number' && dtMs > 0) {
    const rate = batch.calls / (dtMs / 1000);
    state.chain.procRate = state.chain.procRate == null
      ? rate
      : state.chain.procRate * 0.5 + rate * 0.5;
  }
  // Tone-period measurement: zero crossings of the delivered samples over the
  // batch's REAL time span. A 1000 Hz source must read ~1000; ~1050 means the
  // audio reaches us 5 % compressed in wall time (or the source is off).
  if (ctxRate && dtMs > 0 && batch.amp > 0.01 && batch.zc > 4) {
    const f = (batch.zc / 2) / (dtMs / 1000);
    if (f > 30 && f < 10000) {
      state.chain.toneEma = state.chain.toneEma == null
        ? f
        : state.chain.toneEma * 0.5 + f * 0.5;
    }
  }
}

/**
 * Klockkvot = delivered samples / (ctx sampleRate × real time). Two numbers:
 * the total since first delivery (smooth) and the smoothed recent value.
 * ~1.00 is right; ~0.95 means 5 % of the audio never reached this path in
 * real time — exactly the "BPM reads too high" failure mode.
 */
function updateClockRender() {
  const clock = state.clock;
  const ctxRate = state.diagnosis?.ctxRate;
  if (!ctxRate || clock.totalSamples === 0) return; // no audio counted yet → keep '—'
  const now = performance.now();
  const totalSecs = Math.max(0.2, (now - clock.startPerf) / 1000);
  clock.quotientTotal = clock.totalSamples / (ctxRate * totalSecs);
  const win = clock.quotient == null ? '—' : clock.quotient.toFixed(3);
  ui.diagClock.textContent = `${clock.quotientTotal.toFixed(3)} totalt · ${win} senaste s`;
}

/* ---------------------------------------------------------- tid-kedjan */

/**
 * Every link of the audio time chain, each expressed × REAL time
 * (performance.now — proven sane on the problem iPad: the log's elapsed_s
 * matches its ISO timestamps to <0.2 %):
 *  1. Klockkvot   — mic samples / wall (delivery pacing)
 *  2. ctx-tid     — AudioContext.currentTime / wall (context clock pacing)
 *  3. Analysens ljudtid — the analyzer's own audio.to / wall (what tempo is
 *     computed from; comes from reading.audio, resets when the analyzer does)
 *  4. Tonperiod   — measured Hz of a constant source tone vs its known Hz.
 * Whichever row reads 0.95 (or the tone reads 1050 instead of 1000) is where
 * the 5 % lives; if all read 1.00 the tempo error is the source device.
 */
function updateChainRender() {
  const chain = state.chain;
  const ctx = state.audioContext;
  const now = performance.now();

  // 2. ctx.currentTime vs wall, sampled in 0.5 s steps (quantum-noise free).
  if (ctx) {
    if (chain.ctxAnchorPerf == null) {
      chain.ctxAnchor = ctx.currentTime;
      chain.ctxAnchorPerf = now;
    } else if (now - chain.ctxAnchorPerf >= 500) {
      const dtW = (now - chain.ctxAnchorPerf) / 1000;
      const dtC = ctx.currentTime - chain.ctxAnchor;
      const r = dtC / dtW;
      chain.ctxRatio = chain.ctxRatio == null ? r : chain.ctxRatio * 0.8 + r * 0.2;
      chain.ctxAnchor = ctx.currentTime;
      chain.ctxAnchorPerf = now;
    }
  }

  // 3. Analyzer's believed audio time vs wall (only valid while readings flow).
  if (chain.audioBase != null && chain.maxTo > chain.audioBase) {
    const wall = (now - chain.audioBasePerf) / 1000;
    if (wall > 0.5) {
      const r = (chain.maxTo - chain.audioBase) / wall;
      chain.audioRatio = chain.audioRatio == null ? r : chain.audioRatio * 0.7 + r * 0.3;
    }
  }

  ui.diagCtxtime.textContent = chain.ctxRatio == null
    ? '—' : `${chain.ctxRatio.toFixed(3)} × verklig tid`;
  ui.diagAudiotime.textContent = chain.audioRatio == null
    ? '—' : `${chain.audioRatio.toFixed(3)} × verklig tid (medan läsningar pågår)`;
  ui.diagTone.textContent = chain.toneEma == null
    ? '— (spela en konstant ton från click.html)'
    : `${Math.round(chain.toneEma)} Hz mätt (facit: 1000 Hz)`;
  // process()-anrop per sekund: 375 förväntas vid 48 kHz (quantum 128).
  if (state.diagnosis && state.clock.workletOk) {
    const expected = Math.round(state.diagnosis.ctxRate / 128);
    ui.diagProcess.textContent = chain.procRate == null
      ? `mäter… (förväntat ≈ ${expected}/s)`
      : `${chain.procRate.toFixed(1)}/s (förväntat ≈ ${expected}/s vid ${state.diagnosis.ctxRate} Hz)`;
  } else {
    ui.diagProcess.textContent = '—';
  }
}

/* ---------------------------------------------------------------- diagnosis */

function renderDiagnosis() {
  const d = state.diagnosis;
  if (!d) return;
  ui.diagMode.textContent =
    `läge ${d.mode}${d.mode === 'B' ? ' (identiskt med A — liveInput är redan aktiv)' : ''}` +
    (d.mode === 'C' && !d.sampleRateOptionApplied ? ' — C:s sampleRate kunde inte sättas, körde default' : '') +
    (d.mode === 'D' && !d.sampleRateOptionApplied ? ' — 48000 kunde inte sättas, körde default' : '');
  ui.diagCtx.textContent = `${d.ctxRate} Hz` +
    (d.sampleRateOptionApplied ? '' : ' (browserns default)');
  const s = d.trackSettings || {};
  const fmt = (v) => (v == null ? '—' : String(v));
  ui.diagTrack.textContent =
    `sampleRate=${fmt(s.sampleRate)} Hz · sampleSize=${fmt(s.sampleSize)} · ch=${fmt(s.channelCount)} · ` +
    `EC=${fmt(s.echoCancellation)} · NS=${fmt(s.noiseSuppression)} · AGC=${fmt(s.autoGainControl)}` +
    (d.sampleRateOptionApplied === false && d.trackRate == null ? ' · getSettings gav ingen sampleRate' : '');
  ui.diagLiveInput.textContent = 'ja — createRealtimeBpmAnalyzer(ctx, { liveInput: track })';
  ui.diagLatency.textContent =
    `baseLatency=${d.baseLatency == null ? '—' : d.baseLatency.toFixed(4)} s · ` +
    `outputLatency=${d.outputLatency == null ? '—' : d.outputLatency.toFixed(4)} s`;
  // Everything is AudioWorklet on this page: the library's processor and the
  // sample counter both are, and no ScriptProcessorNode exists anywhere.
  ui.diagGraph.textContent =
    `mic → ${d.analyzerNode} (liveInput) + ${d.counterNode} · ` +
    'ScriptProcessorNode: nej (allt är AudioWorklet)';
  if (!state.clock.workletOk) {
    ui.diagClock.textContent = 'ej tillgänglig (sample-räknarens worklet kunde inte startas)';
  }
}

function showMessage(text, kind = 'error') {
  ui.message.textContent = text;
  ui.message.className = `message ${kind === 'info' ? 'info' : ''}`.trim();
  ui.message.hidden = false;
}

function hideMessage() {
  ui.message.hidden = true;
  ui.message.textContent = '';
}

function setUiRunning(running) {
  ui.startButton.disabled = running || state.settingUp;
  ui.stopButton.disabled = !running;
  // Modes apply only at start; a mid-run change would mislead the log.
  ui.modeSelect.disabled = running || state.settingUp;
  ui.startButton.textContent = state.settingUp ? 'Startar…' : '▶ Starta lyssning';
}

function resetSessionDisplay() {
  ui.autoBpm.textContent = '—';
  ui.confidence.textContent = 'Säkerhet: —';
  ui.candidates.replaceChildren();
  const li = document.createElement('li');
  li.className = 'muted';
  li.textContent = '—';
  ui.candidates.appendChild(li);
  ui.engineName.textContent = '';
  ui.elapsed.textContent = '—';
  ui.tFirst.textContent = '—';
  ui.tLock.textContent = '—';
  ui.progressBar.style.width = '0%';
  ui.activityBar.style.width = '0%';
  ui.activityValue.textContent = '—';
  ui.diagClock.textContent = '—';
  ui.diagCtxtime.textContent = '—';
  ui.diagAudiotime.textContent = '—';
  ui.diagTone.textContent = '—';
  ui.diagProcess.textContent = '—';
  ui.kickBpm.textContent = '—';
  ui.kickSub.textContent = 'kick-tidsstämplar · median av 12 intervall';
  ui.scaledBpm.textContent = '—';
  ui.scaledSub.textContent = 'bibliotekets BPM × klockkvot';
}

/* ------------------------------------------------------------------- log */

function appendLogRow(row) {
  state.logs.push(row);

  // Compact preview line; full fidelity lives in the CSV.
  const li = document.createElement('li');
  const main = document.createElement('span');
  main.className = 'log-main';
  const conf = row.confidence === '' ? '—' : `${Math.round(Number(row.confidence) * 100)}%`;
  const cls = row.classification === '' ? '' : ` · ${row.classification}`;
  const dev = row.dev_bpm === '' ? '' : ` (${Number(row.dev_bpm) > 0 ? '+' : ''}${row.dev_bpm})`;
  main.textContent =
    `#${row.session} ${row.elapsed_s}s · ${row.bpm} BPM · ${conf} · ${row.status}${cls}${dev}`;
  li.appendChild(main);

  const bits = [];
  if (row.candidates) bits.push(`kandidater: ${row.candidates}`);
  bits.push(`kickar/5s: ${row.kicks_5s}`);
  if (row.kick_bpm) bits.push(`kickbpm: ${row.kick_bpm}`);
  if (row.scaled_bpm) bits.push(`skalad: ${row.scaled_bpm} (kvot ${row.clock_q})`);
  if (row.reason) bits.push(`orsak: ${row.reason}`);
  if (row.tap_bpm) bits.push(`tapp: ${row.tap_bpm}${row.tap_vs_auto ? ` (${row.tap_vs_auto})` : ''}`);
  if (row.note) bits.push(`“${row.note}”`);
  if (bits.length > 0) {
    const sub = document.createElement('span');
    sub.className = 'log-sub';
    sub.textContent = bits.join(' · ');
    li.appendChild(sub);
  }

  ui.logList.appendChild(li);
  while (ui.logList.children.length > LOG_LIST_MAX) {
    ui.logList.removeChild(ui.logList.firstElementChild);
  }

  ui.logCount.textContent = `(${state.logs.length})`;
  ui.csvButton.disabled = false;
}

function flashLog() {
  ui.logCount.textContent = `(${state.logs.length})`;
  ui.csvButton.disabled = state.logs.length === 0;
}

/** Quote a single CSV field only when it contains ", comma or newline. */
function csvField(value) {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function downloadCsv() {
  if (state.logs.length === 0) return;
  const lines = [CSV_COLUMNS.join(',')];
  for (const row of state.logs) {
    lines.push(CSV_COLUMNS.map((c) => csvField(row[c])).join(','));
  }
  // BOM: Excel otherwise opens UTF-8 CSV as cp1252 and garbles quotes/dashes.
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `auto-bpm-log-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ---------------------------------------------------------------- run math */

/** One row per automatic reading — timestamps are wall-clock (logs only). */
function logReading(reading) {
  const elapsedS = ((performance.now() - state.startedAt) / 1000).toFixed(1);
  const ref = parseRef();
  const tap = currentTapBpm();
  const auto = reading?.bpm;
  const candidates = (reading?.candidates ?? []).map((c) => `${c.bpm}:${c.relation}`).join('|');
  const alias = isAlias(auto, tap, 2) ? 'auto≈2×tapp' : isAlias(auto, tap, 0.5) ? 'auto≈½×tapp' : '';
  // Recording the kick rate next to each reading helps tell "locked on a
  // weak but real pulse" apart from "locked on room noise".
  const kicks = recentKicks().length;
  // Scaled BPM is computed here, not in the render pass: the row must carry
  // the quotient that belongs to THIS reading, not the previous one.
  const q = state.clock.quotientTotal;
  const scaled = auto != null && q != null ? Math.round(auto * q * 10) / 10 : null;

  const primary = activePrimaryBpm();

  appendLogRow({
    timestamp: new Date().toISOString(),
    session: state.session,
    mode: state.mode,
    bpm: auto ?? '',
    bpm_exact: reading?.bpmExact == null ? '' : Number(reading.bpmExact).toFixed(2),
    confidence: reading?.confidence == null ? '' : Number(reading.confidence).toFixed(3),
    candidates,
    ref_bpm: ref ?? '',
    dev_bpm: primary != null && ref != null ? (primary - ref).toFixed(1) : '',
    classification: primary != null && ref != null ? (classify(primary, ref) ?? '') : '',
    tap_bpm: tap != null ? tap.toFixed(1) : '',
    kick_bpm: state.lastKickBpm != null ? state.lastKickBpm.toFixed(1) : '',
    scaled_bpm: scaled != null ? scaled.toFixed(1) : '',
    clock_q: state.clock.quotientTotal == null ? '' : state.clock.quotientTotal.toFixed(3),
    kicks_5s: kicks,
    ctx_time_ratio: state.chain.ctxRatio == null ? '' : state.chain.ctxRatio.toFixed(3),
    audio_time_ratio: state.chain.audioRatio == null ? '' : state.chain.audioRatio.toFixed(3),
    tone_hz: state.chain.toneEma == null ? '' : Math.round(state.chain.toneEma),
    ctx_rate: state.diagnosis?.ctxRate ?? '',
    track_rate: state.diagnosis?.trackRate ?? '',
    base_latency: state.diagnosis?.baseLatency == null ? '' : state.diagnosis.baseLatency.toFixed(4),
    output_latency: state.diagnosis?.outputLatency == null ? '' : state.diagnosis.outputLatency.toFixed(4),
    elapsed_s: elapsedS,
    status: state.status,
    reason: state.reason,
    tap_vs_auto: alias,
    note: ui.note.value.trim(),
  });
}

/**
 * Weak-signal hint: keep quiet, only bother the user when, well after the
 * library's 4 s warm-up, the analyzer has neither read a tempo nor heard a
 * single kick — i.e. it genuinely receives nothing usable.
 */
function maybeWeakSignalHint() {
  if (!state.running || state.firstReading !== 0 || state.kicks.length > 0) return;
  const listeningFor = performance.now() - state.startedAt;
  if (state.status !== 'stopped' && listeningFor > WEAK_SIGNAL_AFTER_MS) {
    showMessage('Analysen hör nästan inget. Kom närmare instrumentet/högtalaren eller höj volymen — i ett för svagt ljud kommer ingen läsning.', 'info');
  }
}

/* ------------------------------------------------------------- start/stop */

/** Dynamic import (not static) so a CDN failure becomes an explainable error. */
let libPromise = null;
function loadLibrary() {
  if (!libPromise) libPromise = import(LIB_URL);
  return libPromise;
}

function describeSetupError(err) {
  const name = err instanceof Error ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Mikrofonen nekades. Tillåt mikrofon för sidan (klicka på låsikonen i adressfältet, eller webbläsarens webbplatsinställningar) och försök igen.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Ingen mikrofon hittades. Koppla in eller välj en mikrofon och försök igen.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Mikrofonen kunde inte startas. Stäng andra program som använder den och försök igen.';
    default:
      return `Kunde inte starta: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Release absolutely everything a start opened — in the documented order. */
function teardownRun() {
  if (state.timer != null) {
    clearInterval(state.timer);
    state.timer = null;
  }
  const { analyzer, stream, audioContext } = state;
  state.analyzer = null;
  state.stream = null;
  state.audioContext = null;
  state.kicks = [];
  state.lastKickStrength = null;
  state.readingTimes = [];
  state.running = false;
  // stop() is final by design — the next start creates a fresh analyzer.
  try { analyzer?.stop(); } catch { /* already dead; nothing to save */ }
  // The browser keeps the mic open (and the recording indicator lit) until
  // every track is stopped; close() alone does NOT release it.
  stream?.getTracks().forEach((track) => track.stop());
  void audioContext?.close().catch(() => {});
  setUiRunning(false);
}

async function startListening() {
  if (state.running || state.settingUp) return;
  if (toneState.running) {
    // Both paths open the mic; two concurrent sessions would fight over it.
    showMessage('Stoppa tontesten först — den håller mikrofonen öppen i en egen session.');
    return;
  }
  if (recState.phase === 'recording' || recState.phase === 'analyzing') {
    showMessage('En R-inspelning pågår — avbryt eller vänta tills den är klar.');
    return;
  }
  state.settingUp = true;
  setUiRunning(true);
  hideMessage();

  try {
    // 1. Library (usually already cached by the pre-warm on page load).
    let createRealtimeBpmAnalyzer;
    try {
      ({ createRealtimeBpmAnalyzer } = await loadLibrary());
    } catch {
      throw new Error('Kunde inte hämta BPM-biblioteket från CDN (jsDelivr). Kontrollera internetanslutningen och ladda om sidan.');
    }

    // 2. The mic, with all "voice mode" processing explicitly off. The mic
    //    comes FIRST now: mode C needs track.getSettings().sampleRate to
    //    configure the AudioContext, and per the library docs awaiting
    //    inside the click chain is fine as long as the click started it.
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Mikrofon-API:t finns inte här — kräver HTTPS (GitHub Pages) eller localhost.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    state.stream = stream;
    const [track] = stream.getAudioTracks();
    const trackSettings = (track.getSettings && track.getSettings()) || {};

    // 3. AudioContext per the selected test mode, inside the same click.
    //    A/B use the browser default context; C pins it to the mic track's
    //    reported rate; D pins 48 kHz. If the platform refuses the
    //    sampleRate option, we fall back to the default and SAY so — the
    //    diagnosis panel must never silently lie about what it measured.
    state.mode = ui.modeSelect.value;
    let ctxOptions;
    if (state.mode === 'C') {
      ctxOptions = trackSettings.sampleRate ? { sampleRate: trackSettings.sampleRate } : undefined;
    } else if (state.mode === 'D') {
      ctxOptions = { sampleRate: 48000 };
    }
    let audioContext;
    let sampleRateOptionApplied = false;
    try {
      audioContext = new AudioContext(ctxOptions ?? undefined);
      sampleRateOptionApplied = ctxOptions?.sampleRate != null;
    } catch {
      // e.g. NotSupportedError for a rate the platform won't take.
      audioContext = new AudioContext();
      sampleRateOptionApplied = false;
    }
    state.audioContext = audioContext;
    await audioContext.resume();

    // 4. The analyzer. Almost all options stay at LIBRARY DEFAULTS on
    //    purpose (tempogram engine over 90–180 BPM — a custom tempoRange
    //    would null out the calibrated confidence). liveInput is ALWAYS
    //    passed: per the docs it makes the analyzer follow the mic track's
    //    clock, so dropped audio doesn't inflate the tempo; mode B exists
    //    only as an on-device control that A really has it active.
    const analyzer = await createRealtimeBpmAnalyzer(audioContext, { liveInput: track });
    state.analyzer = analyzer;

    // 5. Graph: mic → analyzer input. NO connect to destination (feedback).
    const source = audioContext.createMediaStreamSource(stream);
    source.connect(analyzer.input);

    // 6. Sample counter — parallel tap for the klockkvot diagnosis.
    //    addModule may fail on ancient worklet-lacking browsers: degrade to
    //    a dash in the diagnosis row instead of killing the experiment.
    try {
      await audioContext.audioWorklet.addModule(counterModuleUrl);
      const counter = new AudioWorkletNode(audioContext, 'sample-counter');
      source.connect(counter);
      counter.port.onmessage = (event) => noteBatch(event.data);
      state.clock.workletOk = true;
    } catch {
      state.clock.workletOk = false;
    }

    // 7. Events.
    analyzer.on('reading', (reading) => {
      if (state.firstReading === 0) state.firstReading = performance.now() - state.startedAt;
      state.reading = reading;
      state.readingTimes.push(performance.now());
      // Rate indicator only needs the last seconds; cap for long sessions.
      if (state.readingTimes.length > 200) state.readingTimes.splice(0, 100);
      // Tid-kedjan link 3: anchor the analyzer's own audio time (reading
      // .audio spans reset whenever the analyzer says its clock restarts).
      const audio = reading.audio;
      if (audio && audio.to != null) {
        if (state.chain.audioBase == null ||
            (audio.from != null && audio.from + 1 < state.chain.lastFrom)) {
          state.chain.audioBase = audio.from ?? 0;
          state.chain.audioBasePerf = performance.now();
          state.chain.maxTo = audio.from ?? 0;
        }
        if (audio.from != null) state.chain.lastFrom = audio.from;
        if (audio.to > state.chain.maxTo) state.chain.maxTo = audio.to;
      }
      hideMessage(); // a reading arrived → any weak-signal hint is obsolete
      logReading(reading);
      renderReading();
    });
    // Kicks = the analyzer's own report of every beat it hears; they drive
    // the activity meter, and their RECEIPT stamps (performance.now) drive
    // the mode-E kick clock: BPM from the median of the last kick intervals
    // via the same pure computeBpm the tap path uses. Receipt-stamping means
    // wall clock ONLY — the analyzer's internal audio time is deliberately
    // bypassed, which is exactly what makes E a control for ipad delivery.
    analyzer.on('kick', ({ contextTime, strength }) => {
      state.kicks.push(contextTime);
      // Window only holds the last few seconds — keep the array small.
      if (state.kicks.length > 200) state.kicks.splice(0, 100);
      state.lastKickStrength = typeof strength === 'number' ? strength : null;
      state.kickStamps.push(performance.now());
      if (state.kickStamps.length > KICK_OPTIONS.windowIntervals + 1) {
        state.kickStamps.shift();
      }
      const raw = computeBpm(state.kickStamps, KICK_OPTIONS);
      state.lastKickBpm = raw == null ? null : Math.round(raw * 10) / 10;
      renderKickCard();
    });
    analyzer.on('statechange', ({ to, reason }) => {
      state.status = to.status;
      state.reason = reason ?? '';
      // The analyzer's audio timeline restarts on these — the chain anchor
      // must restart with it or the ratio would lean against stale base.
      if (to.status === 'listening' &&
          ['audio-lost', 'tempo-changed', 'reset'].includes(state.reason)) {
        state.chain.audioBase = null;
        state.chain.audioBasePerf = null;
        state.chain.maxTo = 0;
      }
      if (to.status === 'locked') {
        if (state.firstLock === 0) state.firstLock = performance.now() - state.startedAt;
        // While locked the tempo can still drift without a statechange —
        // the reading event keeps the display live; this just anchors lock time.
        if (to.reading && state.reading == null) state.reading = to.reading;
      }
      renderStatus();
    });
    analyzer.on('progress', ({ fraction }) => {
      state.progress = fraction;
      renderStatus();
    });
    analyzer.on('error', ({ name, message }) => {
      // Non-fatal analysis errors surface, but don't tear the run down.
      showMessage(`Analysfel (${name}): ${message}`, 'info');
    });

    // 8. Session bookkeeping.
    state.session += 1;
    state.running = true;
    state.startedAt = performance.now();
    state.firstReading = 0;
    state.firstLock = 0;
    state.reading = null;
    state.status = 'listening';
    state.reason = '';
    state.progress = 0;
    state.kicks = [];
    state.lastKickStrength = null;
    state.readingTimes = [];
    state.kickStamps = [];
    state.lastKickBpm = null;
    state.lastScaledBpm = null;
    renderBpmCards();
    state.diagnosis = {
      mode: state.mode,
      ctxRate: audioContext.sampleRate,
      trackRate: trackSettings.sampleRate ?? null,
      trackSettings,
      liveInput: true,
      sampleRateOptionApplied,
      baseLatency: typeof audioContext.baseLatency === 'number' ? audioContext.baseLatency : null,
      outputLatency: typeof audioContext.outputLatency === 'number' ? audioContext.outputLatency : null,
      analyzerNode: analyzer.input?.constructor?.name ?? '—',
      counterNode: state.clock.workletOk ? 'AudioWorkletNode (sample-counter)' : 'ej startad',
    };
    state.clock = { startPerf: null, lastPost: null, totalSamples: 0,
                    quotient: null, quotientTotal: null,
                    workletOk: state.clock.workletOk };
    state.chain = { ctxAnchor: null, ctxAnchorPerf: null, ctxRatio: null,
                    audioBase: null, audioBasePerf: null, maxTo: 0,
                    audioRatio: null, toneEma: null, procRate: null };
    state.window = { ring: null, analyzer: null, stats: { frames: 0, calls: 0 },
                     startedAt: 0, last: null };
    renderBpmCards();
    renderDiagnosis();
    resetSessionDisplay();
    renderStatus();
    // 9. Mode G: window recorder + rolling offline analysis in parallel
    //    with the untouched realtime analyzer (same source, own worklet).
    if (state.mode === 'G') {
      void setupWindowCapture(audioContext, source);
    }
    state.timer = setInterval(() => {
      renderElapsed();
      renderActivity();
      updateClockRender();
      updateChainRender();
      maybeWeakSignalHint();
      if (state.mode === 'G' && state.window.analyzer) {
        state.window.analyzer.tick();
        renderWindowCard();
      }
    }, 100);
    showMessage(`Session #${state.session} igång (läge ${state.mode}) — mikrofonen är öppen.`, 'info');
  } catch (err) {
    // Whatever was half-opened must not leak: mic tracks, context, analyzer.
    state.status = '—';
    renderStatus();
    teardownRun();
    showMessage(describeSetupError(err));
  } finally {
    state.settingUp = false;
    setUiRunning(state.running);
  }
}

function stopListening() {
  if (!state.running && !state.settingUp) return;
  teardownRun();
  state.status = 'stopped';
  renderStatus();
  showMessage('Stoppad — mikrofonen är släppt.', 'info');
}

/* -------------------------------------------------------------------- tap */

function registerTap(now) {
  state.taps.push(now);
  // Same sliding window as the app's engine: last 8 intervals + 1 stamp.
  if (state.taps.length > TAP_OPTIONS.windowIntervals + 1) state.taps.shift();
  renderTap();
}

/** Keep the active mode chip + diagnosis row in sync with the select. */
function renderModeChip() {
  // While stopped the select IS the mode (it applies at the next start and
  // is locked during a run) — state.mode follows it so card accents and the
  // deviation label preview E/F before Start too.
  if (!ui.modeSelect.disabled) state.mode = ui.modeSelect.value;
  const mode = state.mode;
  ui.modeChip.textContent = `Läge ${mode}`;
  renderBpmCards();
  if (!state.running && !state.settingUp) {
    ui.diagMode.textContent =
      `läge ${mode} valt — gäller nästa Start` +
      (mode === 'B' ? ' (identiskt med A: liveInput är alltid aktiv)' : '') +
      (mode === 'E' ? ' (BPM räknas ur kick-tidsstämplar, finnas vid sidan av bibliotekets)' : '') +
      (mode === 'F' ? ' (skalad BPM = bibliotekets × klockkvot, bredvid råvärden)' : '');
  }
  renderDeviation();
}

/* ------------------------------------------------------------------ wiring */

ui.startButton.addEventListener('click', () => { ui.startButton.blur(); startListening(); });
ui.stopButton.addEventListener('click', () => { ui.stopButton.blur(); stopListening(); });

ui.modeSelect.addEventListener('change', renderModeChip);

ui.tapButton.addEventListener('pointerdown', (event) => {
  // pointerdown, not click: the tap needs the earliest timestamp we can get.
  event.preventDefault(); // no focus ring dance — click blurring is handled below
  registerTap(performance.now());
});

document.addEventListener('keydown', (event) => {
  if (event.code !== 'ArrowRight' || event.repeat) return;
  const target = event.target;
  if (target instanceof HTMLElement &&
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  registerTap(performance.now());
});

// Pedal hygiene (same reasoning as the app): a focused button would eat the
// next pedal arrow; blur everything after its click completes.
document.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (button) button.blur();
});

ui.tapReset.addEventListener('click', () => {
  state.taps = [];
  renderTap();
});

ui.refBpm.addEventListener('input', renderDeviation);
ui.refClear.addEventListener('click', () => {
  ui.refBpm.value = '';
  renderDeviation();
});

ui.csvButton.addEventListener('click', downloadCsv);
ui.logClear.addEventListener('click', () => {
  state.logs = [];
  ui.logList.replaceChildren();
  flashLog();
});

// Pre-warm the CDN module so a Start click isn't slowed by the download.
loadLibrary().catch(() => {
  // Silent: the Start handler reports it properly when actually used.
});

/* ------------------------------------------------------------- läge G */

/** Chunks from the window-recorder worklet: cumulative stats + samples. */
function onWindowChunk(batch) {
  if (!state.window.ring || batch.n == null) return;
  state.window.ring.write(batch.samples);
  state.window.stats.frames = batch.frames;
  state.window.stats.calls = batch.calls;
}

/** Comparison card + diagnostic counters (called ~1/s + on results). */
function renderWindowCard(result) {
  const ctxRate = state.diagnosis?.ctxRate;
  const oldBpm = state.reading?.bpm;
  const last = state.window.last;
  const newReading = last?.reading;
  const newBpm = newReading?.bpm ?? null;

  ui.winOldBpm.textContent = oldBpm != null ? String(oldBpm) : '—';
  ui.winNewBpm.textContent = newBpm != null ? String(newBpm) : '—';
  ui.winDiff.textContent = (oldBpm != null && newBpm != null)
    ? `${newBpm - oldBpm > 0 ? '+' : ''}${newBpm - oldBpm} BPM`
    : '—';
  ui.winConf.textContent = newReading?.confidence == null
    ? '—'
    : `${Math.round(newReading.confidence * 100)} %`;
  ui.winRate.textContent = ctxRate != null ? `${ctxRate} Hz` : '—';
  if (state.window.ring && ctxRate) {
    const dur = state.window.ring.filled() / ctxRate;
    ui.winBuffer.textContent = `${dur.toFixed(1)} s / 10 s`;
  }
  const exec = last?.executionMs;
  const avg = state.window.analyzer?.averageExecutionMs;
  ui.winExec.textContent = exec == null
    ? '—'
    : `${Math.round(exec)} ms (medel ${avg == null ? '—' : Math.round(avg)})`;

  if (state.window.ring && ctxRate) {
    const frames = state.window.stats.frames;
    const elapsedS = Math.max(0.001, (performance.now() - state.window.startedAt) / 1000);
    const expected = ctxRate * elapsedS;
    const ratio = frames / expected;
    const w = state.window.analyzer;
    ui.winDiag.textContent =
      `mottagna samplingar: ${frames.toLocaleString('sv-SE')} · förväntat: ${Math.round(expected).toLocaleString('sv-SE')} · ` +
      `kvot: ${ratio.toFixed(3)} · callbacks: ${state.window.stats.calls.toLocaleString('sv-SE')} · ` +
      `klara fönster: ${w ? w.completed : 0} · skippade: ${w ? w.skipped : 0}`;
  }
}

/**
 * Mode G only: attach the window recorder to the same source node as the
 * library's own analyzer (its behavior untouched), build the 10 s ring at
 * the CONTEXT's actual sample rate, and start the non-overlapping 2 s
 * window schedule. tick() is driven by the session's existing interval.
 */
async function setupWindowCapture(ctx, source) {
  try {
    await ctx.audioWorklet.addModule(windowRecorderModuleUrl);
    const node = new AudioWorkletNode(ctx, 'window-recorder', { outputChannelCount: [1] });
    source.connect(node);
    node.port.onmessage = (event) => onWindowChunk(event.data);
    state.window.ring = createRingBuffer(Math.round(10 * ctx.sampleRate));
    state.window.stats = { frames: 0, calls: 0 };
    state.window.startedAt = performance.now();
    state.window.analyzer = createWindowedAnalyzer({
      intervalMs: 2000,
      getSnapshot: () => {
        const ring = state.window.ring;
        // Null until the full 10 s is captured — not counted as skipped.
        if (ring.filled() < ring.capacity) return null;
        const out = new Float32Array(ring.capacity); // one alloc per window (main thread)
        ring.readWindow(out);
        return out;
      },
      analyze: async (snapshot) => {
        // THE reuse point: the library's offline algorithm, byte-for-byte
        // the same function that read 120.05 on the iPad recording.
        const { analyzeFullBuffer } = await loadLibrary();
        const ab = new AudioBuffer({
          numberOfChannels: 1,
          length: snapshot.length,
          sampleRate: ctx.sampleRate,
        });
        ab.copyToChannel(snapshot, 0);
        return analyzeFullBuffer(ab);
      },
      onResult: (result) => {
        state.window.last = result;
        renderWindowCard(result);
      },
      onError: (error) => {
        showMessage(`Fönsteranalysfel: ${error instanceof Error ? error.message : String(error)}`, 'info');
      },
    });
    node.port.postMessage('start');
  } catch (err) {
    // Mode G degrades to plain A-mode with a note if worklets don't start.
    showMessage(`Fönsterinspelningen kunde inte startas: ${err instanceof Error ? err.message : String(err)}`, 'info');
  }
}

/* --------------------------------------------------------------- tontest */

/**
 * Standalone tone measurement: own mic session, high-resolution FFT
 * (AnalyserNode fftSize 32768), peak picked between 200 and 5000 Hz and
 * refined by parabolic interpolation in the dB domain, converted to Hz with
 * the context's own sampleRate. The median of the last 20 readings is what
 * the user judges: a 1000 Hz source reading a steady 1050 means the SOURCE
 * plays 5 % fast; combined with the klockkvot it separates a slow-delivering
 * chain from a fast-playing phone. Same mic constraints as mode A; the mic
 * is fully released on Stoppa (tracks stopped + context closed).
 */
const toneState = {
  running: false,
  settingUp: false,
  ctx: null,
  stream: null,
  analyser: null,
  data: null,
  samples: [],
  timer: null,
};

const TONE_MIN_HZ = 200;
const TONE_MAX_HZ = 5000;
/** Below this (dBFS) the window holds only noise — do not feed the median. */
const TONE_MIN_DB = -75;

function toneExpectedHz() {
  const value = Number(ui.toneExpected.value);
  return Number.isFinite(value) && value >= TONE_MIN_HZ && value <= TONE_MAX_HZ ? value : null;
}

function measureToneOnce() {
  if (!toneState.running || !toneState.analyser) return;
  toneState.analyser.getFloatFrequencyData(toneState.data);
  const binHz = toneState.ctx.sampleRate / toneState.analyser.fftSize;
  // Peak search window in bins (interior indices: parabola needs ±1).
  const iStart = Math.max(1, Math.ceil(TONE_MIN_HZ / binHz));
  const iEnd = Math.min(toneState.data.length - 2, Math.floor(TONE_MAX_HZ / binHz));
  let best = iStart;
  for (let i = iStart; i <= iEnd; i++) {
    if (toneState.data[i] > toneState.data[best]) best = i;
  }
  if (toneState.data[best] < TONE_MIN_DB) {
    ui.toneLast.textContent = '— (för tyst)';
    return;
  }
  // Parabolic interpolation of the dB peak → sub-bin frequency.
  const y1 = toneState.data[best - 1];
  const y2 = toneState.data[best];
  const y3 = toneState.data[best + 1];
  const denom = y1 - 2 * y2 + y3;
  const delta = denom === 0
    ? 0
    : Math.max(-0.5, Math.min(0.5, 0.5 * (y1 - y3) / denom));
  const hz = (best + delta) * binHz;
  toneState.samples.push(hz);
  if (toneState.samples.length > 20) toneState.samples.shift();

  const med = median(toneState.samples);
  const expected = toneExpectedHz();
  ui.toneLast.textContent = `${hz.toFixed(1)} Hz`;
  ui.toneMedian.textContent = med == null ? '—' : `${med.toFixed(1)} Hz`;
  ui.toneQuota.textContent = expected != null && med != null
    ? `${(med / expected).toFixed(4)} ×`
    : '— (ange förväntad Hz)';
  ui.toneMeta.textContent =
    `sampleRate: ${toneState.ctx.sampleRate} Hz · fft: ${toneState.analyser.fftSize} · mätningar: ${toneState.samples.length}`;
}

/** Release everything the tone test opened — every track + the context. */
function teardownTone() {
  if (toneState.timer != null) { clearInterval(toneState.timer); toneState.timer = null; }
  toneState.stream?.getTracks().forEach((track) => track.stop());
  void toneState.ctx?.close().catch(() => {});
  toneState.ctx = null;
  toneState.stream = null;
  toneState.analyser = null;
  toneState.data = null;
  toneState.samples = [];
  toneState.running = false;
  ui.toneStop.hidden = true;
  ui.toneMeasure.disabled = false;
  ui.toneMeasure.textContent = 'Mät ton';
}

async function startToneMeasure() {
  if (toneState.running || toneState.settingUp) return;
  if (state.running) {
    showMessage('Stoppa lyssnings-sessionen först — en mikrofon, en ägare.', 'info');
    return;
  }
  if (recState.phase === 'recording' || recState.phase === 'analyzing') {
    showMessage('En R-inspelning pågår — avbryt eller vänta tills den är klar.');
    return;
  }
  toneState.settingUp = true;
  ui.toneMeasure.disabled = true;
  hideMessage();
  try {
    // Same mic constraints as mode A: voice processing off.
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Mikrofon-API:t finns inte här — kräver HTTPS (GitHub Pages) eller localhost.');
    }
    toneState.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    toneState.ctx = new AudioContext();
    await toneState.ctx.resume();
    const source = toneState.ctx.createMediaStreamSource(toneState.stream);
    const analyser = toneState.ctx.createAnalyser();
    analyser.fftSize = 32768; // max FFT — ~1.5 Hz bins at 48 kHz
    analyser.smoothingTimeConstant = 0; // averaging blurs the peak
    source.connect(analyser); // analyser is a sink: never to destination
    toneState.analyser = analyser;
    toneState.data = new Float32Array(analyser.frequencyBinCount);
    toneState.running = true;
    measureToneOnce();
    toneState.timer = setInterval(measureToneOnce, 1000);
    ui.toneStop.hidden = false;
    ui.toneMeasure.textContent = 'Mäter…';
    showMessage('Tontest igång — spela en konstant ton och läs medianen. Stoppa när du är klar (släpper mikrofonen).', 'info');
  } catch (err) {
    teardownTone();
    showMessage(describeSetupError(err));
  } finally {
    toneState.settingUp = false;
  }
}

function stopToneMeasure() {
  if (!toneState.running && !toneState.settingUp) return;
  teardownTone();
  showMessage('Tontest stoppat — mikrofonen är släppt.', 'info');
}

ui.toneMeasure.addEventListener('click', () => { ui.toneMeasure.blur(); startToneMeasure(); });
ui.toneStop.addEventListener('click', () => { ui.toneStop.blur(); stopToneMeasure(); });

/* ------------------------------------------------------- läge R: spela in */

/**
 * Mode R: capture 30 s of RAW mic audio in an own AudioWorklet, then judge
 * delivery off-line: received frames vs wall time (dropout quotient) and
 * process() calls vs sampleRate/128 per second (scheduler regularity).
 * analyzeFullBuffer runs AFTER the capture, so the recording shows the tempo
 * that IS in the data — if R says 120 while live says 126 at the same
 * material, the problem is the realtime path, not the audio.
 */
const recState = {
  phase: 'idle', // idle | prep | recording | analyzing | done
  ctx: null,
  stream: null,
  wallStart: 0,
  frames: 0,
  calls: 0,
  sampleRate: null,
  buffer: null,
  playCtx: null,
  playSrc: null,
  finishTimer: null,
  countdown: null,
};

function recSetUi(phase) {
  const busy = phase === 'recording' || phase === 'analyzing' || phase === 'prep';
  ui.recButton.disabled = busy;
  ui.recAbort.hidden = phase !== 'recording';
  const ready = phase === 'done' && recState.buffer != null;
  ui.recPlay.disabled = !ready;
  ui.recWav.disabled = !ready;
}

/** Release mic + capture context at once; nothing else depends on them. */
function teardownRecordingNodes() {
  if (recState.countdown != null) { clearInterval(recState.countdown); recState.countdown = null; }
  if (recState.finishTimer != null) { clearTimeout(recState.finishTimer); recState.finishTimer = null; }
  recState.stream?.getTracks().forEach((track) => track.stop());
  void recState.ctx?.close().catch(() => {});
  recState.ctx = null;
  recState.stream = null;
}

async function startRecording() {
  if (['prep', 'recording', 'analyzing'].includes(recState.phase)) return;
  if (state.running) { showMessage('Stoppa lyssnings-sessionen först — en mikrofon, en ägare.'); return; }
  if (toneState.running) { showMessage('Stoppa tontesten först — en mikrofon, en ägare.'); return; }
  recState.phase = 'prep';
  recSetUi('recording');
  hideMessage();
  ui.recStatus.textContent = 'Öppnar mikrofonen…';
  try {
    // Same constraints as mode A — that is the point of mode R.
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Mikrofon-API:t finns inte här — kräver HTTPS (GitHub Pages) eller localhost.');
    }
    recState.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const ctx = new AudioContext();
    recState.ctx = ctx;
    await ctx.resume();
    await ctx.audioWorklet.addModule(recorderModuleUrl);
    const node = new AudioWorkletNode(ctx, 'raw-recorder', { outputChannelCount: [1] });
    const source = ctx.createMediaStreamSource(recState.stream);
    source.connect(node);
    node.port.onmessage = (event) => onRecorderResult(event.data);
    node.port.postMessage('start');
    recState.wallStart = performance.now();
    recState.sampleRate = ctx.sampleRate;
    recState.phase = 'recording';
    ui.recStatus.textContent = 'Spelar in… 0 s av 30.';
    recState.countdown = setInterval(() => {
      const s = Math.min(30, Math.floor((performance.now() - recState.wallStart) / 1000));
      ui.recStatus.textContent = `Spelar in… ${s} s av 30.`;
    }, 500);
    recState.finishTimer = setTimeout(() => { node.port.postMessage('finish'); }, 30000);
  } catch (err) {
    teardownRecordingNodes();
    recState.phase = 'idle';
    recSetUi('idle');
    ui.recStatus.textContent = 'Inget inspelat.';
    showMessage(describeSetupError(err));
  }
}

function abortRecording() {
  if (recState.phase !== 'recording') return;
  teardownRecordingNodes();
  recState.phase = 'idle';
  recSetUi('idle');
  ui.recBpm.textContent = '—';
  ui.recConf.textContent = 'Inspelningen avbröts — inget sparades.';
  ui.recStatus.textContent = 'Avbruten — mikrofonen är släppt.';
}

function renderRecResult(reading) {
  if (!reading || reading.bpm == null) {
    ui.recBpm.textContent = '—';
    ui.recConf.textContent = 'analyzeFullBuffer hittade ingen tempo i inspelningen.';
    ui.recCandidates.replaceChildren();
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = '—';
    ui.recCandidates.appendChild(li);
    return;
  }
  ui.recBpm.textContent = String(reading.bpm);
  ui.recConf.textContent =
    `bpmExact: ${reading.bpmExact == null ? '—' : Number(reading.bpmExact).toFixed(2)} · ` +
    `säkerhet: ${reading.confidence == null ? '—' : Math.round(reading.confidence * 100) + ' %'}` +
    (reading.engine ? ` · ${reading.engine}` : '');
  ui.recCandidates.replaceChildren();
  const candidates = reading.candidates ?? [];
  if (candidates.length === 0) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = '—';
    ui.recCandidates.appendChild(li);
  } else {
    for (const candidate of candidates) {
      const li = document.createElement('li');
      const relation = RELATION_LABELS[candidate.relation] ?? candidate.relation;
      li.textContent = `${candidate.bpm} `;
      const rel = document.createElement('span');
      rel.className = 'rel';
      rel.textContent = relation;
      li.appendChild(rel);
      ui.recCandidates.appendChild(li);
    }
  }
}

async function onRecorderResult(msg) {
  recState.wallEnd = performance.now();
  recState.frames = msg.frames;
  recState.calls = msg.calls;
  const durationS = (recState.wallEnd - recState.wallStart) / 1000;
  const expected = recState.sampleRate * durationS;
  const quotient = expected > 0 ? msg.frames / expected : null;
  const callsExpected = (recState.sampleRate / 128) * durationS;

  // The mic is no longer needed the moment the raw data is in.
  teardownRecordingNodes();

  const fmt = (v) => Math.round(v).toLocaleString('sv-SE');
  ui.recSamples.textContent = fmt(msg.frames);
  ui.recExpected.textContent =
    `${fmt(expected)} (${recState.sampleRate} Hz × ${durationS.toFixed(2)} s)`;
  ui.recQuotient.textContent = quotient == null ? '—' : quotient.toFixed(3);
  ui.recCalls.textContent = fmt(msg.calls);
  ui.recCallsExp.textContent =
    `${fmt(callsExpected)} (${durationS.toFixed(2)} s × ${recState.sampleRate}/128)`;
  ui.recCallsRate.textContent = `${(msg.calls / durationS).toFixed(1)}/s`;

  if (msg.frames === 0) {
    recState.phase = 'idle';
    recSetUi('idle');
    ui.recStatus.textContent = 'Inget inspelades — mikrofonen levererade inga samplingar.';
    return;
  }

  recState.phase = 'analyzing';
  recSetUi('analyzing');
  ui.recStatus.textContent = 'Analyserar offline med analyzeFullBuffer…';
  try {
    const buffer = new AudioBuffer({
      numberOfChannels: 1,
      length: msg.frames,
      sampleRate: recState.sampleRate,
    });
    buffer.copyToChannel(msg.samples, 0);
    recState.buffer = buffer;
    const { analyzeFullBuffer } = await loadLibrary();
    const reading = await analyzeFullBuffer(buffer);
    renderRecResult(reading);
    recState.phase = 'done';
    recSetUi('done');
    ui.recStatus.textContent =
      `Klar — ${fmt(msg.frames)} samplingar på ${durationS.toFixed(2)} s (kvot ${quotient.toFixed(3)}).` +
      (quotient != null && quotient < 0.98 ? ' KVOTEN VISAR TAPP — jämför med live-lägets klockkvot.' : '');
  } catch (err) {
    recState.phase = 'idle';
    recSetUi('idle');
    ui.recStatus.textContent = `Analysen misslyckades: ${err instanceof Error ? err.message : err}`;
  }
}

function toggleRecordPlayback() {
  if (!recState.buffer) return;
  if (recState.playSrc) {
    try { recState.playSrc.onended = null; recState.playSrc.stop(); } catch { /* gone */ }
    recState.playSrc = null;
    ui.recPlay.textContent = '▶ Spela upp inspelningen';
    return;
  }
  if (!recState.playCtx) recState.playCtx = new AudioContext();
  void recState.playCtx.resume().catch(() => {});
  const src = recState.playCtx.createBufferSource();
  src.buffer = recState.buffer;
  src.connect(recState.playCtx.destination);
  src.onended = () => {
    recState.playSrc = null;
    ui.recPlay.textContent = '▶ Spela upp inspelningen';
  };
  recState.playSrc = src;
  src.start();
  ui.recPlay.textContent = '■ Stoppa uppspelning';
}

/** PCM16 mono WAV writer. */
function encodeWav16(buffer) {
  const frames = buffer.length;
  const channel = buffer.getChannelData(0);
  const bytes = 44 + frames * 2;
  const view = new DataView(new ArrayBuffer(bytes));
  const writeStr = (o, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, bytes - 8, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);        // PCM chunk size
  view.setUint16(20, 1, true);         // PCM
  view.setUint16(22, 1, true);         // mono
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true);         // block align
  view.setUint16(34, 16, true);        // bits
  writeStr(36, 'data');
  view.setUint32(40, frames * 2, true);
  let o = 44;
  for (let i = 0; i < frames; i++, o += 2) {
    const v = Math.max(-1, Math.min(1, channel[i]));
    view.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7FFF, true);
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

async function downloadRecordingWav() {
  if (!recState.buffer) return;
  ui.recWav.disabled = true;
  try {
    // WAV 48 kHz mono per spec — resample when the context ran another rate.
    let out = recState.buffer;
    if (out.sampleRate !== 48000) {
      const octx = new OfflineAudioContext(1, Math.ceil(out.duration * 48000), 48000);
      const src = octx.createBufferSource();
      src.buffer = out;
      src.connect(octx.destination);
      src.start();
      out = await octx.startRendering();
    }
    const url = URL.createObjectURL(encodeWav16(out));
    const a = document.createElement('a');
    a.href = url;
    a.download = `auto-bpm-inspelning-48k-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } finally {
    recSetUi(recState.phase);
  }
}

ui.recButton.addEventListener('click', () => { ui.recButton.blur(); startRecording(); });
ui.recAbort.addEventListener('click', () => { ui.recAbort.blur(); abortRecording(); });
ui.recPlay.addEventListener('click', () => { ui.recPlay.blur(); toggleRecordPlayback(); });
ui.recWav.addEventListener('click', () => { ui.recWav.blur(); downloadRecordingWav(); });

// Static page facts: which browser reports itself (iPad WebKit diagnosis).
ui.diagUa.textContent = navigator.userAgent;
renderModeChip();
