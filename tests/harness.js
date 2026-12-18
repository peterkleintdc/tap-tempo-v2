/**
 * Shared micro test harness for the zero-dependency suites.
 *
 * ~50 lines instead of a test framework — the repo rule is NO dependencies,
 * and this is all the structure the pure-function suites need. The same
 * file runs in Node (node tests/*.test.js → console + exit code) and in
 * the browser (tests/tests.html → rendered results).
 *
 * Each suite file calls test()/assert() at import time and ends with a
 * report() call. In the browser the counters are shared module state, so
 * the second suite's report() re-renders the CUMULATIVE result.
 */

let passed = 0;
const failures = [];

export function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    failures.push(`${name}\n    ${error.message}`);
  }
}

export function assert(condition, message) {
  if (!condition) throw new Error(message ?? 'assertion failed');
}

export function assertClose(actual, expected, tolerance = 0.01, label = '') {
  assert(
    Math.abs(actual - expected) <= tolerance,
    `${label}expected ~${expected} (±${tolerance}), got ${actual}`,
  );
}

export function report(suiteName) {
  if (typeof document === 'undefined') {
    for (const failure of failures) console.error(`FAIL  ${failure}`);
    console.log(`${suiteName}: ${passed} passed, ${failures.length} failed`);
    if (failures.length > 0) process.exitCode = 1; // gates scripts/CI later
  } else {
    const root = document.getElementById('results');
    root.replaceChildren(); // cumulative re-render (see header note)
    const summary = document.createElement('h1');
    summary.textContent = failures.length === 0
      ? `All ${passed} tests passed ✔`
      : `${failures.length} of ${passed + failures.length} tests failed ✘`;
    root.appendChild(summary);
    for (const failure of failures) {
      const item = document.createElement('pre');
      item.textContent = `FAIL  ${failure}`;
      root.appendChild(item);
    }
  }
}
