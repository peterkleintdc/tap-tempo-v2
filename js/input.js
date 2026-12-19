/**
 * input.js — focus rules for the gesture surfaces.
 *
 * WHY this exists: the metronome's tap surfaces preventDefault() their
 * pointerdown (swipe disambiguation + double-tap-zoom suppression). A
 * canceled pointerdown has no derived mousedown, and Chrome Android moves
 * focus — including the BLUR of a currently focused editable — only on
 * that mousedown. So an edit that is still focused (Enter/Go commits, the
 * keyboard dismissed with Android Back) SURVIVES taps on the tap surface,
 * and Chromium then resurfaces the hidden keyboard for the still-focused
 * editor instead of registering the tap.
 *
 * The fix is explicit: a deliberate tap outside an editor COMMITS the
 * edit (blur fires any pending change event first) and releases focus
 * before the tap is processed. Pure DOM-in / DOM-out so it is testable
 * headless (see tests/input-focus.test.js) with the same fake-DOM
 * approach as the tour suite.
 */

/**
 * Blur a focused FORM EDITOR on an explicit tap elsewhere.
 *
 * Only editors (input / textarea / select) are released: buttons already
 * blur themselves after click (the app's pedal-safe focus convention),
 * and blurring them here would add nothing while widening the rule.
 *
 * @param {Element|null} active  document.activeElement at gesture start
 * @param {Element} [surface]  the tapped surface — an editor INSIDE it is
 *   left alone (its own tap is the editing session, not a "tap elsewhere")
 * @returns {boolean} true when a focused editor was blurred
 */
export function releaseEditorFocus(active, surface) {
  if (!active || typeof active.blur !== 'function') return false;
  if (surface && typeof surface.contains === 'function' && surface.contains(active)) {
    return false; // the tap landed on the editing session itself
  }
  const tag = active.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    active.blur(); // fires pending change (commit) + the app's blur sync
    return true;
  }
  return false;
}
