/**
 * Input-focus suite — the rule that fixes the "keyboard reopens instead
 * of registering a tap" Chrome-Android bug:
 *
 * Tapping a gesture surface (metronome stage / tap zone) must RELEASE a
 * still-focused BPM editor before the tap is processed. The surfaces'
 * preventDefault()-ed pointerdown suppresses the focus-changing mousedown,
 * so an edit survives taps unless the release is explicit (js/input.js).
 *
 * These tests pin THE RULE headlessly with a fake DOM (browser-level
 * tap behavior itself needs a device — see the delivery notes). Runs with
 * `node tests/input-focus.test.js` (npm test).
 */

import { test, assert, report } from './harness.js';
import { releaseEditorFocus } from '../js/input.js';

/** Minimal fake element: editable tagName, blur spy, contains() tree. */
function fakeEl(tag = 'div') {
  return {
    tagName: tag, // the module reads tagName, like the real DOM
    children: [],
    blurred: 0,
    blur() {
      this.blurred += 1;
    },
    appendChild(child) {
      this.children.push(child);
      child.parentElement = this;
      return child;
    },
    contains(other) {
      let node = other;
      while (node) {
        if (node === this) return true;
        node = node.parentElement;
      }
      return false;
    },
  };
}

// Common ancestor for the "element exists on the page" cases.
const body = fakeEl('BODY');

test('a focused BPM input is released when the user taps the stage', () => {
  const surface = fakeEl('metro-tapfield');
  const input = fakeEl('INPUT'); // #metro-bpm-input, still focused
  input.focused = true;
  const body = fakeEl('BODY');
  body.appendChild(surface);
  body.appendChild(input);

  assert(releaseEditorFocus(input, surface) === true, 'released');
  assert(input.blurred === 1, 'blur called exactly once');
});

test('an edit INSIDE the tapped surface is left alone', () => {
  const surface = fakeEl('surface');
  const input = fakeEl('INPUT');
  surface.appendChild(input); // the editing session belongs to the tap

  assert(releaseEditorFocus(input, surface) === false, 'not released');
  assert(input.blurred === 0, 'no blur');
});

test('non-editors are never blurred (buttons keep their own convention)', () => {
  const surface = fakeEl('metro-tapfield');
  const button = fakeEl('BUTTON');
  const div = fakeEl('DIV');
  body.appendChild(button);
  body.appendChild(div);

  assert(releaseEditorFocus(button, surface) === false, 'button untouched');
  assert(releaseEditorFocus(div, surface) === false, 'div untouched');
  assert(button.blurred === 0 && div.blurred === 0);
});

test('no focused element (or garbage) is a safe no-op', () => {
  const surface = fakeEl('metro-tapfield');
  assert(releaseEditorFocus(null, surface) === false);
  assert(releaseEditorFocus(undefined, surface) === false);
  assert(releaseEditorFocus('junk', surface) === false);
});

test('textarea and select editors release like inputs', () => {
  const surface = fakeEl('metro-tapfield');
  const textarea = fakeEl('TEXTAREA');
  const select = fakeEl('SELECT');
  body.appendChild(textarea);
  body.appendChild(select);

  assert(releaseEditorFocus(textarea, surface) === true && textarea.blurred === 1);
  assert(releaseEditorFocus(select, surface) === true && select.blurred === 1);
});

report('input focus');
