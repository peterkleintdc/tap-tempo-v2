/**
 * Settings persistence. The only place that touches localStorage.
 *
 * Kept separate from UI and engine so that:
 * - the validation logic (parseSettings) is pure and unit-testable,
 * - a future metronome feature can add its own settings here without
 *   touching tempo.js or ui.js.
 *
 * WHY a versioned key: if the settings shape ever changes, bump the suffix
 * so old (incompatible) stored data is ignored instead of half-parsed.
 */

import { DEFAULT_KEYS, KEY_FUNCTIONS, normalizeKeys } from './keys.js';

const STORAGE_KEY = 'tap-tempo-v2:settings:v1';

export const DEFAULT_SETTINGS = {
  greenThreshold: 2, // BPM
  yellowThreshold: 5, // BPM
  timeoutMs: 3000, // seconds of silence before a series locks
};

// Hard clamps: settings come from localStorage (user-editable), so treat
// them as untrusted input — an absurd value must never break the app.
const LIMITS = {
  greenThreshold: [1, 30],
  yellowThreshold: [1, 30],
  timeoutMs: [500, 60_000],
};

function clampNumber(value, [min, max], fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/**
 * Validate/sanitize an unknown value into a full settings object.
 * Pure — exported for tests. Unknown or missing fields fall back to
 * defaults; out-of-range values are clamped; green > yellow is swapped
 * (rather than rejected) because that is always what the user meant.
 *
 * @param {unknown} raw  parsed JSON or anything else
 * @returns {{ greenThreshold: number, yellowThreshold: number, timeoutMs: number }}
 */
export function parseSettings(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  let green = clampNumber(o.greenThreshold, LIMITS.greenThreshold, DEFAULT_SETTINGS.greenThreshold);
  let yellow = clampNumber(o.yellowThreshold, LIMITS.yellowThreshold, DEFAULT_SETTINGS.yellowThreshold);
  if (green > yellow) [green, yellow] = [yellow, green];
  const timeoutMs = Math.round(
    clampNumber(o.timeoutMs, LIMITS.timeoutMs, DEFAULT_SETTINGS.timeoutMs),
  );
  return { greenThreshold: Math.round(green), yellowThreshold: Math.round(yellow), timeoutMs };
}

/**
 * Load settings from localStorage. Fails silently (returns defaults) when
 * storage is unavailable — e.g. Safari private mode throws on access.
 */
export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    return parseSettings(raw);
  } catch {
    // Corrupt JSON, storage blocked or unsupported: defaults are always safe.
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * Save settings. Fails silently when storage is unavailable: a tempo app in
 * private mode losing persisted settings is acceptable; crashing is not.
 */
export function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ *
 * Metronome settings — deliberately a SEPARATE versioned key, per the
 * same conventions as the tempo settings: untrusted input, strict
 * clamping, silent failures on blocked storage. Never merged into the
 * tempo settings object: the two modes evolve independently.
 * ------------------------------------------------------------------ */

const METRONOME_STORAGE_KEY = 'tap-tempo-v2:metronome:v1';

export const DEFAULT_METRONOME_SETTINGS = {
  bpm: 120,
  volume: 0.8,
  muted: false, // muted = visual only
  visualMode: 'flash', // the only visual mode shipped today (js/visuals.js)
  beatsPerBar: 4, // 4/4 only for now; a parameter for the future
};

const METRONOME_LIMITS = {
  bpm: [30, 200], // same range the UI and clampBpm() enforce
  volume: [0, 1],
  beatsPerBar: [2, 8], // future-proof; UI keeps 4
};

// Extend this list together with js/visuals.js when new modes arrive.
const VISUAL_MODE_NAMES = ['flash'];

/**
 * Validate/sanitize unknown data into metronome settings (pure, tested).
 */
export function parseMetronomeSettings(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    bpm: Math.round(clampNumber(o.bpm, METRONOME_LIMITS.bpm, DEFAULT_METRONOME_SETTINGS.bpm)),
    volume: Math.round(clampNumber(o.volume, METRONOME_LIMITS.volume, DEFAULT_METRONOME_SETTINGS.volume) * 100) / 100,
    muted: o.muted === true,
    visualMode: VISUAL_MODE_NAMES.includes(o.visualMode) ? o.visualMode : DEFAULT_METRONOME_SETTINGS.visualMode,
    beatsPerBar: Math.round(clampNumber(o.beatsPerBar, METRONOME_LIMITS.beatsPerBar, DEFAULT_METRONOME_SETTINGS.beatsPerBar)),
  };
}

/** Same fail-silent strategy as loadSettings() (private mode, corrupt JSON). */
export function loadMetronomeSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(METRONOME_STORAGE_KEY) ?? 'null');
    return parseMetronomeSettings(raw);
  } catch {
    return { ...DEFAULT_METRONOME_SETTINGS };
  }
}

export function saveMetronomeSettings(settings) {
  try {
    localStorage.setItem(METRONOME_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ *
 * Keyboard & pedal bindings — deliberately a THIRD versioned key, per
 * the same conventions as the other settings groups: untrusted input,
 * strict sanitizing, silent failures on blocked storage. The mapping
 * data itself (action ids, codes, defaults) lives in js/keys.js so a
 * native app shell can reuse it; only THIS module touches storage.
 * ------------------------------------------------------------------ */

const KEYS_STORAGE_KEY = 'tap-tempo-v2:keys:v1';

/**
 * Validate/sanitize unknown data into a key mapping (pure, tested).
 * Wraps keys.js normalizeKeys — kept here so the settings layer stays
 * the single parse/load/save surface, exactly like the other groups.
 */
export function parseKeysSettings(raw) {
  return normalizeKeys(raw);
}

/** Same fail-silent strategy as loadSettings() (private mode, corrupt JSON). */
export function loadKeysSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS_STORAGE_KEY) ?? 'null');
    return parseKeysSettings(raw);
  } catch {
    return { ...DEFAULT_KEYS };
  }
}

/** Persist key bindings. Fails silently when storage is unavailable. */
export function saveKeysSettings(mapping) {
  try {
    localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(normalizeKeys(mapping)));
  } catch {
    /* ignore */
  }
}

/** The Settings dialog shows actions in this stable order. */
export const keyActionOrder = KEY_FUNCTIONS.map((fn) => ({
  id: fn.id,
  label: fn.label,
  optional: fn.optional === true,
}));

