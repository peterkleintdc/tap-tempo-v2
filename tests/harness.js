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

/**
 * Registers a test. Sync bodies count immediately (all existing suites);
 * an async body counts its pass/fail as soon as it settles — the suites
 * that use it (the tour machine) `await test(...)` explicitly, so the
 * execution order and the final report stay correct.
 */
export function test(name, fn) {
  const result = fn();
  if (result instanceof Promise) {
    // The RETURNED promise is the settled chain, not the raw body
    // promise: the tour suite awaits `test(...)` at top level, so a test
    // rejection must never escape past the bookkeeping below (an escaped
    // rejection would crash the whole Node run).
    const settled = result.then(
      () => {
        passed += 1;
      },
      (error) => {
        failures.push(`${name}\n    ${error.message}`);
      },
    );
    return settled;
  }
  passed += 1;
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
  const root =
    typeof document === 'undefined' ? null : document.getElementById('results');
  if (!root) {
    // headless (Node): console + non-zero exit code so scripts/CI gate
    for (const failure of failures) console.error(`FAIL  ${failure}`);
    console.log(`${suiteName}: ${passed} passed, ${failures.length} failed`);
    if (failures.length > 0) process.exitCode = 1;
  } else {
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
