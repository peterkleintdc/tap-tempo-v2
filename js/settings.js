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
