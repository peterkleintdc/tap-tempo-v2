/**
 * keys.js — keyboard & pedal mapping, deliberately SEPARATED from the
 * actions it triggers. The app wires action IDs once (createKeyRouter);
 * which physical key runs which action is pure data (DEFAULT_KEYS) that
 * users can rebind in Settings, and that a future Android/iOS shell can
 * drive from non-keyboard controllers via router.dispatch(actionId)
 * — no keyboard event required.
 *
 * Key identity: KeyboardEvent.code ONLY (physical key, layout-independent:
 * an AirTurn pedal "page D" and a Swedish keyboard's arrows agree on
 * 'ArrowDown' even when the OS layout differs, and code survives both
 * Chrome desktop and Chrome on Android BT keyboards).
 *
 * Rules baked in here (they are part of the pedal contract):
 * - auto-repeat is ignored for EVERY action: one press = one action;
 * - an action without a binding, or with a mapping to nothing, never
 *   dispatches;
 * - bindings are plain event.code strings ('ArrowDown', 'KeyA',
 *   'Space', 'NumpadEnter', ...) or null (unbound).
 */

/**
 * All bindable actions, in Settings display order. `optional` marks the
 * extras that ship UNBOUND by default (the primary four cover the two-pedal
 * use case: right pedal = tap/stop, left pedal = context action).
 * DEFAULT_KEYS pairs the arrows with the letter row R/A/F/G; everything is
 * rebindable in Settings, and no binding may silently shadow another.
 */
export const KEY_FUNCTIONS = [
  { id: 'tapStop', label: 'Tap / Stop' },
  { id: 'contextAction', label: 'Context action' },
  { id: 'prevView', label: 'Previous view' },
  { id: 'nextView', label: 'Next view' },
  { id: 'toggleAuto', label: 'Toggle Auto' },
  { id: 'resetAll', label: 'Reset all', optional: true },
  { id: 'fullscreen', label: 'Full screen', optional: true },
  { id: 'graphToggle', label: 'Show / hide graph', optional: true },
];

/** Views in navigation order — prev/next wrap around (two views today). */
export const KEY_VIEWS = ['tap', 'metronome'];

/**
 * Standard mapping (the spec's default table):
 * ↓ = right pedal (tap / stop), ↑ = left pedal (context action),
 * ← = previous view, → = next view, and the letter row:
 * A = toggle Auto, R = Reset all, F = full screen, G = show/hide graph.
 */
export const DEFAULT_KEYS = {
  tapStop: 'ArrowDown',
  contextAction: 'ArrowUp',
  prevView: 'ArrowLeft',
  nextView: 'ArrowRight',
  toggleAuto: 'KeyA',
  resetAll: 'KeyR',
  fullscreen: 'KeyF',
  graphToggle: 'KeyG',
};

/**
 * v1-era defaults, BEFORE toggleAuto and the letter-row defaults arrived
 * (0.5.0). The stored keys:v1 migration needs them to tell "never chosen"
 * (optional action still null → may receive its new default) from
 * "explicitly unbound" (a non-null-default action set to null → stays
 * null, a deliberate removal), per the migration spec.
 */
export const V1_DEFAULT_KEYS = {
  tapStop: 'ArrowDown',
  contextAction: 'ArrowUp',
  prevView: 'ArrowLeft',
  nextView: 'ArrowRight',
  toggleAuto: undefined, // did not exist in v1
  resetAll: null,
  fullscreen: null,
  graphToggle: null,
};

/** Monochrome glyph for the arrows, else the Settings name (display). */
export function shortKeyLabel(code) {
  if (code === 'ArrowDown') return '↓';
  if (code === 'ArrowUp') return '↑';
  if (code === 'ArrowLeft') return '←';
  if (code === 'ArrowRight') return '→';
  return formatCode(code);
}

/** Event.code charset: letters, digits, underscores. Anything else is junk. */
const CODE_PATTERN = /^[A-Za-z0-9_]{1,32}$/;

/** A binding must be a plausible event.code or null; storage is untrusted. */
export function sanitizeCode(value) {
  if (value == null) return null;
  if (typeof value !== 'string') return null;
  if (value === 'none') return null;
  return CODE_PATTERN.test(value) ? value : null;
}

/**
 * Validate/sanitize an unknown object into a full mapping (pure, exported
 * for the settings layer): unknown action ids are dropped, junk codes
 * become null, missing keys fall back to DEFAULT_KEYS.
 */
export function normalizeKeys(raw) {
  const out = { ...DEFAULT_KEYS };
  if (!(raw && typeof raw === 'object')) return out;
  for (const { id } of KEY_FUNCTIONS) {
    if (id in raw) out[id] = sanitizeCode(raw[id]);
  }
  return out;
}

/** Which action (if any) is currently bound to this event.code? */
export function functionBoundTo(mapping, code) {
  for (const { id } of KEY_FUNCTIONS) {
    if (mapping[id] && mapping[id] === code) return id;
  }
  return null;
}

/** Human display for a binding: 'KeyJ' → 'J', 'Digit3' → '3', null → '—'. */
export function formatCode(code) {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return code;
}

/**
 * The runtime dispatcher. One instance for the whole app: main.js wires
 * each action once with on(), feeds keydowns through handleKeydown() and
 * updates the mapping after Settings changes with setMapping().
 *
 * handleKeydown returns the action id when it DISPATCHED (the caller then
 * preventDefaults / stops further handling) or null when the key is
 * unbound, repeated (auto-repeat is never a second press) or has no
 * handler wired — the caller decides what "not consumed" means.
 */
export function createKeyRouter() {
  const handlers = {}; // actionId → wired function
  /** Bindings as STORED: action → code (matches the settings/learning UI).
      Dispatch needs the reverse index, built on every setMapping() — a
      duplicated code would shadow, but the settings layer prevents dupes. */
  let bindings = { ...DEFAULT_KEYS };
  let codeToAction = {};

  function setMapping(next) {
    bindings = { ...next };
    codeToAction = {};
    for (const { id } of KEY_FUNCTIONS) {
      const code = bindings[id];
      if (code) codeToAction[code] = id;
    }
  }

  function getMapping() {
    return bindings;
  }

  function on(actionId, handler) {
    handlers[actionId] = handler;
  }

  function handleKeydown(event) {
    if (event.repeat) return null; // a held pedal never machine-guns
    const actionId = codeToAction[event?.code];
    if (!actionId) return null;
    const handler = handlers[actionId];
    if (typeof handler !== 'function') return null;
    handler(event);
    return actionId;
  }

  /**
   * Direct action trigger for display/controller glue that has no DOM
   * keyboard (Android/iOS shells). No-op when the action has no handler.
   */
  function dispatch(actionId) {
    const handler = handlers[actionId];
    if (typeof handler === 'function') handler(null);
    return typeof handler === 'function';
  }

  return { setMapping, getMapping, on, handleKeydown, dispatch };
}
