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

import { DEFAULT_KEYS, KEY_FUNCTIONS, normalizeKeys, sanitizeCode, V1_DEFAULT_KEYS } from './keys.js';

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
 * Keyboard & pedal bindings — a versioned key (v2), per the same
 * conventions as the other settings groups: untrusted input, strict
 * sanitizing, silent failures on blocked storage. The mapping data
 * itself (action ids, codes, defaults) lives in js/keys.js so a native
 * app shell can reuse it; only THIS module touches storage.
 *
 * WHY v2: 0.5.0 stored keys:v1 with SEVEN actions where Reset all /
 * Full screen / Show-hide graph were null by default. v2 adds Toggle
 * Auto and the letter-row defaults (R/A/F/G). The one-time v1→v2
 * migration keeps every non-null user binding verbatim, keeps explicit
 * unbindings of the four primary actions, and fills the new defaults
 * ONLY where the user made no choice AND the key is still free — a
 * silently shadowed binding would be worse than a missing convenience
 * key. After migration the result is written to v2 (one-time).
 * ------------------------------------------------------------------ */

const KEYS_STORAGE_KEY = 'tap-tempo-v2:keys:v2';
const KEYS_V1_STORAGE_KEY = 'tap-tempo-v2:keys:v1';

/**
 * Validate/sanitize unknown data into a key mapping (pure, tested).
 * Wraps keys.js normalizeKeys — kept here so the settings layer stays
 * the single parse/load/save surface, exactly like the other groups.
 */
export function parseKeysSettings(raw) {
  return normalizeKeys(raw);
}

/**
 * One-time migration v1 → v2 (pure, tested). `storedRaw` is the raw v1
 * record; the output is full v2 DEFAULT_KEYS with the user's choices
 * layered on. The decisive subtlety: v1's Clear button was DISABLED for
 * unbound actions, so in v1 a null means different things per action —
 * - stored code (non-null): a real user binding → kept verbatim, key claimed;
 * - stored null on a v1-primary action (its v1 default was a code): a
 *   deliberate unbinding → respected, stays null;
 * - null/missing on toggleAuto (new in v2) or on the v1-optional actions
 *   (their v1 default WAS null — nothing was ever "chosen"): the new v2
 *   default fills in, unless another kept binding already occupies its
 *   key (a silently shadowed binding would be worse than no key).
 */
export function migrateKeysV1ToV2(storedRaw) {
  const raw = storedRaw && typeof storedRaw === 'object' ? storedRaw : {};
  const out = {};
  const taken = new Set();
  // Pass 1 sanitizes the RAW record — deliberately NOT through
  // normalizeKeys(), which would inject the v2 defaults (KeyA et al.)
  // into a v1 record and invent bindings the user never had.
  for (const { id } of KEY_FUNCTIONS) {
    if (id in raw) {
      const code = sanitizeCode(raw[id]);
      if (code) {
        out[id] = code;
        taken.add(code);
      }
    }
  }
  for (const { id } of KEY_FUNCTIONS) {
    if (out[id]) continue; // a kept user binding already decided this slot
    const v2Default = DEFAULT_KEYS[id];
    if (!v2Default) {
      out[id] = null;
      continue;
    }
    const existedInV1 = id in V1_DEFAULT_KEYS;
    const explicitlyUnbound =
      existedInV1 && V1_DEFAULT_KEYS[id] !== null && id in raw && sanitizeCode(raw[id]) === null;
    if (explicitlyUnbound) {
      out[id] = null;
    } else {
      out[id] = taken.has(v2Default) ? null : v2Default;
    }
  }
  return out;
}

/** Same fail-silent strategy as loadSettings() (private mode, corrupt JSON). */
export function loadKeysSettings() {
  let migrated = null;
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS_STORAGE_KEY) ?? 'null');
    if (raw) return parseKeysSettings(raw);
  } catch {
    /* corrupt v2 → fall through to migration/defaults */
  }
  try {
    const v1Raw = JSON.parse(localStorage.getItem(KEYS_V1_STORAGE_KEY) ?? 'null');
    if (v1Raw) {
      migrated = migrateKeysV1ToV2(v1Raw);
      // Write the migration through: one-time, and keys:v1 stays as backup.
      try {
        localStorage.setItem(KEYS_STORAGE_KEY, JSON.stringify(migrated));
      } catch {
        /* storage blocked → migrate in memory only, every load re-derives */
      }
      return parseKeysSettings(migrated);
    }
  } catch {
    /* corrupt v1 → defaults */
  }
  return { ...DEFAULT_KEYS };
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

/* ------------------------------------------------------------------ *
 * Right-pedal behavior in the Tap/Auto view — its own tiny versioned
 * key (it belongs to the keyboard/pedals group but is a MODE, not a
 * binding: 'tap' = register taps, 'auto' = toggle the microphone BPM).
 * Stored as the string itself. Unknown/junk data → 'tap' (the default).
 * ------------------------------------------------------------------ */

const PEDAL_BEHAVIOR_KEY = 'tap-tempo-v2:pedalbehavior:v1';

/** Validate into 'tap' | 'auto' (pure, tested). */
export function parsePedalBehavior(raw) {
  return raw === 'auto' ? 'auto' : 'tap';
}

export function loadPedalBehavior() {
  try {
    return parsePedalBehavior(JSON.parse(localStorage.getItem(PEDAL_BEHAVIOR_KEY) ?? 'null'));
  } catch {
    return 'tap';
  }
}

export function savePedalBehavior(behavior) {
  try {
    localStorage.setItem(PEDAL_BEHAVIOR_KEY, JSON.stringify(parsePedalBehavior(behavior)));
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ *
 * Onboarding state — the interactive introduction's versioned key.
 * Two booleans is all the persistent state there is:
 * - `completed` — the user finished the tour. Never auto-show again
 *   (only an explicit re-start, e.g. from Settings → Help).
 * - `optedOut`  — the user pressed "Don't show again". Never auto-show
 *   until they re-enable it in Settings → Help.
 * "Not now" writes NOTHING: the welcome dialog then shows again next
 * start, exactly as the spec asks. Bump the suffix if the shape ever
 * changes so old records are ignored instead of half-parsed.
 * ------------------------------------------------------------------ */

const ONBOARDING_STORAGE_KEY = 'tap-tempo-v2:onboarding:v1';

export const DEFAULT_ONBOARDING_STATE = {
  completed: false,
  optedOut: false,
  /* How the user wants to control TapTempo — chosen once after the
     welcome screen, changeable in Settings → Help. 'touchscreen' is the
     default: the main tour then never mentions pedals. Purely a
     PRESENTATION choice — the app's capabilities never change. */
  controlMethod: 'touchscreen', // 'touchscreen' | 'keyboard' | 'pedals'
};

const CONTROL_METHODS = ['touchscreen', 'keyboard', 'pedals'];

/** Validate/sanitize unknown data into onboarding state (pure, tested). */
export function parseOnboardingState(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    completed: o.completed === true,
    optedOut: o.optedOut === true,
    controlMethod: CONTROL_METHODS.includes(o.controlMethod)
      ? o.controlMethod
      : DEFAULT_ONBOARDING_STATE.controlMethod,
  };
}

/** Same fail-silent strategy as loadSettings() (private mode, corrupt JSON). */
export function loadOnboardingState() {
  try {
    return parseOnboardingState(JSON.parse(localStorage.getItem(ONBOARDING_STORAGE_KEY) ?? 'null'));
  } catch {
    return { ...DEFAULT_ONBOARDING_STATE };
  }
}

export function saveOnboardingState(state) {
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(parseOnboardingState(state)));
  } catch {
    /* ignore */
  }
}

/**
 * Should the welcome dialog auto-show at app start? Pure, tested:
 * only users who have NEITHER completed the tour nor opted out see it
 * again — "Not now" alone never silences it.
 */
export function shouldAutoShowOnboarding(state) {
  const s = parseOnboardingState(state);
  return !s.completed && !s.optedOut;
}

