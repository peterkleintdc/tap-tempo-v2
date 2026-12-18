/**
 * Visual beat modes, behind a deliberately tiny interface so others can be
 * added later (e.g. a pulsing circle) without touching the metronome
 * engine or main.js:
 *
 *   Contract: create(element, { reducedMotion }) → { show(beat), reset() }
 *   - show(beatIndex) is called once per due beat (0-based; index 0 is the
 *     accented bar-start beat), pushed by the rAF loop that consumes beats
 *     from the AUDIO clock — never from wall/Date timers.
 *   - reset() clears any active state (stop, mode switch).
 *
 * Registration: add new modes to VISUAL_MODES below and extend
 * VISUAL_MODE_NAMES in js/settings.js (both must agree). The UI never
 * special-cases a mode by name beyond looking it up here.
 */

export const VISUAL_MODES = {
  flash: createFlashVisual,
};

/** Look up + construct; unknown names fall back 'flash' (never crash). */
export function createVisual(name, element, options) {
  const factory = VISUAL_MODES[name] ?? VISUAL_MODES.flash;
  return factory(element, options);
}

/**
 * The default visual: full-surface flash. Beat 1 = red, beats 2–4 = white
 * (CSS classes .flash-accent / .flash-beat in styles.css; text/controls
 * stay readable — CSS flips foreground colors during the flash).
 *
 * `prefers-reduced-motion` is honored BOTH in CSS (dimmer colors via the
 * media query) and here (shorter hold time — a hard, bright full-screen
 * blink is exactly what reduce-motion users ask to avoid).
 *
 * WHY the forced reflow (`void el.offsetWidth`): re-adding the same class
 * within one frame would not restart the CSS transition; cancelling the
 * class and forcing a style recalc does. This runs max once per beat —
 * cheap even at 200 BPM.
 */
export function createFlashVisual(element, { reducedMotion = false } = {}) {
  const HOLD_MS = reducedMotion ? 70 : 120;
  let hideTimer = null;

  function show(beat) {
    clearTimeout(hideTimer);
    element.classList.remove('flash-accent', 'flash-beat');
    void element.offsetWidth; // restart the CSS transition (see doc block)
    element.classList.add(beat === 0 ? 'flash-accent' : 'flash-beat');
    hideTimer = setTimeout(() => {
      element.classList.remove('flash-accent', 'flash-beat');
    }, HOLD_MS);
  }

  function reset() {
    clearTimeout(hideTimer);
    element.classList.remove('flash-accent', 'flash-beat');
  }

  return { show, reset };
}
