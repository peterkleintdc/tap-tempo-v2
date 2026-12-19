const splash = document.getElementById('startup-splash');
const listeners = new AbortController();
const options = { capture: true, signal: listeners.signal };
let afterSplash;
let interrupted = false;

function dismissSplash(early = false) {
  interrupted = early;
  if (splash) splash.hidden = true;
  listeners.abort();
  if (!interrupted) afterSplash?.();
  afterSplash = undefined;
}

splash?.addEventListener('animationend', (event) => {
  if (event.target === splash) dismissSplash();
}, options);

// Remove on first input without consuming it. pagehide also prevents a
// restored page from replaying a splash that was still animating.
for (const type of ['pointerdown', 'keydown', 'pagehide']) {
  window.addEventListener(type, () => dismissSplash(true), options);
}
for (const type of ['error', 'unhandledrejection']) {
  window.addEventListener(type, () => dismissSplash(), options);
}

export function afterStartupSplash(callback) {
  // The optional first-run dialog would otherwise cover the startup logo.
  // If the user has already started interacting, offer the tour next launch.
  if (interrupted) return;
  afterSplash = callback;
  if (!splash || splash.hidden || getComputedStyle(splash).animationName === 'none') dismissSplash();
}
