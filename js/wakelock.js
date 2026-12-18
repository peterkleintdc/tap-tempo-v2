/**
 * Screen Wake Lock: keeps the phone display on while the app is open —
 * essential on stage, where touching the screen to re-brighten it would
 * register taps or ruin the moment.
 *
 * WHY a wrapper module: the API is unsupported on some browsers (Safari
 * before 16.4, Firefox) and can reject for reasons we do not care about
 * (low battery, OS policy, preview iframes). The app must work fine
 * without it, so every failure is silent by design.
 */

export function createWakeLock() {
  /** @type {WakeLockSentinel|null} */
  let sentinel = null;
  let desired = false; // true once the app has "opened" and wants the lock

  async function acquire() {
    // Guarded, not try/caught: avoids throwing-loop attempts on browsers
    // where the attribute does not exist at all.
    if (!desired || !('wakeLock' in navigator) || sentinel) return;
    try {
      sentinel = await navigator.wakeLock.request('screen');
      // The browser may release the lock on its own (tab switch, battery
      // saver). Null the handle so a later acquire() can request a new one.
      sentinel.addEventListener('release', () => {
        sentinel = null;
      });
    } catch {
      // Unsupported, denied or page hidden: fail silently by design.
    }
  }

  // The lock is automatically dropped while the page is hidden. Re-acquire
  // when the user returns — WITHOUT requiring them to re-open the app,
  // since on stage that hand-off often happens mid-song.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') acquire();
  });

  desired = true;
  acquire();
}
