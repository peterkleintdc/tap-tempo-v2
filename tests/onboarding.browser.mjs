/**
 * Optional real-browser coverage. Run against a static server with
 * PLAYWRIGHT_MODULE pointing to an external Playwright installation.
 * The app and npm test do not depend on Playwright.
 */
import assert from 'node:assert/strict';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const url = process.env.TAPTEMPO_URL ?? 'http://localhost:8000/';
const browser = await chromium.launch();

async function mobile(width, run) {
  const page = await browser.newPage({
    viewport: { width, height: 660 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  const tap = (selector) => page.locator(selector).tap();
  const next = () => tap('.driver-popover-next-btn');
  const text = (selector, hasText) => page.locator(selector, { hasText }).waitFor();
  const title = (name) => text('.driver-popover-title', name);
  const done = (message) => text('.tt-tour-status.tt-done', message);
  page.setDefaultTimeout(5000);
  try {
    await run({ page, tap, next, text, title, done });
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function beat(page, tap, surface, count = 4) {
  for (let i = 0; i < count; i++) {
    if (i > 0) await page.waitForTimeout(420); // real taps at a steady tempo
    await tap(surface);
  }
}

async function swipe(page, surface, direction) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const box = await page.locator(surface).boundingBox();
    const start = box.x + box.width * (direction < 0 ? 0.75 : 0.25);
    const points = (x) => [{ x, y: box.y + box.height / 2 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(start) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(start + 80 * direction) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
}

async function walkthrough(width) {
  await mobile(width, async ({ page, tap, next, title, done }) => {
    await page.addInitScript(() => {
      localStorage.setItem('tap-tempo-v2:keys:v2', JSON.stringify({
        tapStop: 'KeyJ', contextAction: 'KeyK', prevView: 'ArrowLeft', nextView: 'ArrowRight',
      }));
    });
    await page.goto(url);
    await tap('#welcome-continue');
    await tap('#welcome-start');
    await title('Make your first measurement');
    await beat(page, tap, '#tap-zone');
    await done('First tempo measured');
    await next();
    await next();
    await done('saved as the reference');
    const firstGraph = await page.locator('#graph').evaluate((canvas) => canvas.toDataURL());
    await next();
    await beat(page, tap, '#tap-zone');
    await done('Second series started');
    await next();
    await done('Second measurement saved');
    await next();
    assert.equal(await page.locator('#series-list .series-row').count(), 2);
    assert.notEqual(await page.locator('#graph').evaluate((canvas) => canvas.toDataURL()), firstGraph);
    await next();
    await tap('#graph-expand');
    await page.locator('#graph-dialog[open]').waitFor();
    await tap('#graph-close');
    await next();
    await next();
    await tap('#reset-button');
    await done('Everything cleared');
    await next();
    await tap('.tt-tour-link'); // Auto is covered independently below.

    await title('Open the metronome');
    if (width === 320) await swipe(page, '#tap-zone', -1);
    else await tap('#mode-metronome');
    await done('in the metronome');
    // CDP swipes and Playwright's own touchscreen use separate touch
    // sessions. Check the button with a mouse directly after a CDP swipe.
    if (width === 320) await page.locator('.driver-popover-next-btn').click();
    else await next();
    await title('Set an exact BPM');
    const field = page.locator('#metro-bpm-input');
    await field.tap();
    await field.fill('134');
    // Checks the compact layout, not Android's keyboard itself.
    await page.setViewportSize({ width, height: 360 });
    await page.locator('.driver-popover-next-btn').tap({ trial: true });
    await field.press('Enter');
    await done('134 BPM');
    assert.equal(await field.evaluate((el) => el === document.activeElement), false);
    await page.setViewportSize({ width, height: 660 });
    await next();
    await tap('#metro-play');
    await done('is playing');
    await next();
    await tap('#metro-play');
    await done('Stopped');
    await next();
    await beat(page, tap, '#metro-tapfield', 3);
    await done('New tempo applied');
    assert.equal(await field.evaluate((el) => el === document.activeElement), false);
    const tempo = await field.inputValue();
    await next();
    await tap('#metro-play');
    await done('Playing at');
    await next();
    if (width === 320) await swipe(page, '#metro-tapfield', 1);
    else await page.keyboard.press('ArrowLeft');
    await done(`Reference set: ${tempo}`);
    if (width === 320) await page.locator('.driver-popover-next-btn').click();
    else await next();
    await beat(page, tap, '#tap-zone');
    await done(`Ref ${tempo}`);
    await next();
    await tap('.tt-tour-btn-primary');
    assert.equal(await page.locator('#series-list .series-row').count(), 0);

    await tap('#settings-button');
    await tap('#help-pedals');
    await title('Bluetooth pedals — connect');
    await next();
    await title('Bluetooth pedals — verify input');
    await page.keyboard.press('j');
    await page.keyboard.press('k');
    await done('KeyJ and KeyK');
    await next();
    await tap('#settings-button');
    await tap('#settings-save');
    await done('Your keys are configured');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('tap-tempo-v2:keys:v2')));
    assert.equal(saved.tapStop, 'KeyJ');
    assert.equal(saved.contextAction, 'KeyK');
    await next();
    await next();
    await title('Bluetooth pedals — practice');
    await tap('#metro-play');
    await page.waitForFunction(() => document.getElementById('metro-play').classList.contains('playing'));
    await page.keyboard.press('j');
    await page.waitForTimeout(420);
    await page.keyboard.press('j');
    await page.waitForTimeout(420);
    await page.keyboard.press('j');
    await page.keyboard.press('k');
    await page.waitForFunction(() => document.getElementById('metro-play').classList.contains('playing'));
    await page.keyboard.press('k');
    await done('Practice complete');
    assert.equal(await page.locator('.tt-tour-checklist .tt-done').count(), 5);
    await tap('.driver-popover-close-btn');
  });
  console.log(`${width}px walkthrough passed`);
}

async function autoPractice() {
  await mobile(360, async ({ page, tap, next, text, title, done }) => {
    // Real browser events and audio tracks, with a deterministic analyzer
    // and no physical mic. The CDN's real Driver.js remains in use.
    await page.addInitScript(() => {
      window.testMic = { calls: 0, allow: false };
      navigator.mediaDevices.getUserMedia = async () => {
        window.testMic.calls++;
        if (!window.testMic.allow) throw new DOMException('Denied by test', 'NotAllowedError');
        const source = new AudioContext();
        window.testMic.source = source;
        window.testMic.stream = source.createMediaStreamDestination().stream;
        if (window.testMic.defer) await new Promise((resolve) => { window.testMic.release = resolve; });
        return window.testMic.stream;
      };
    });
    await page.route(/cdn\.jsdelivr\.net\/npm\/realtime-bpm-analyzer@/, (route) => route.fulfill({
      contentType: 'application/javascript',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: `export function createRealtimeBpmAnalyzer(context) {
        const callbacks = {};
        window.testMic.read = () => {
          callbacks.reading({ bpm: 60, bpmExact: 60, confidence: 0.62, candidates: [] });
          callbacks.statechange({ to: { status: 'settling' } });
        };
        return { input: context.createGain(), on: (type, fn) => { callbacks[type] = fn; }, stop() {} };
      }`,
    }));
    await page.goto(url);
    await tap('#welcome-later');
    await tap('#settings-button');
    await tap('#help-auto');
    await title('Start Auto');
    assert.equal(await page.evaluate(() => window.testMic.calls), 0);
    await tap('#auto-toggle');
    await text('.driver-popover-description', 'access was denied');
    await page.evaluate(() => { window.testMic.allow = true; });
    await tap('#auto-toggle');
    await done('Auto is listening');
    await next();
    await page.evaluate(() => window.testMic.read());
    await text('.driver-popover-description', '62 %');
    await next();
    await tap('#tap-zone');
    await done('Your taps were registered.');
    assert.doesNotMatch(await page.locator('.tt-tour-status').textContent(), /adjusted/);
    await page.waitForTimeout(420);
    await tap('#tap-zone');
    await done('Auto adjusted its tempo interpretation.');
    await next();
    await tap('#auto-toggle');
    await done('microphone is released');
    assert.equal(await page.evaluate(() => window.testMic.stream.getTracks()[0].readyState), 'ended');
    await tap('.driver-popover-close-btn');

    await page.evaluate(() => { window.testMic.defer = true; });
    await tap('#settings-button');
    await tap('#help-auto');
    await title('Start Auto');
    await tap('#auto-toggle');
    await page.waitForFunction(() => typeof window.testMic.release === 'function');
    await tap('.driver-popover-close-btn');
    await page.evaluate(() => window.testMic.release());
    await page.waitForFunction(() => window.testMic.stream.getTracks()[0].readyState === 'ended');
  });
  console.log('360px Auto practice passed with simulated audio input');
}

try {
  for (const width of [320, 400]) await walkthrough(width);
  await autoPractice();
} finally {
  await browser.close();
}
