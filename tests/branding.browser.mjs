/**
 * Optional Chromium coverage with Playwright installed outside the project.
 * Set TAPTEMPO_SCREENSHOTS to an existing directory to save visual checks.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const url = process.env.TAPTEMPO_URL ?? 'http://localhost:8000/';
const screenshots = process.env.TAPTEMPO_SCREENSHOTS;
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const browser = await chromium.launch();

async function mobile(width, height, options = {}) {
  const page = await browser.newPage({
    viewport: { width, height }, isMobile: true, hasTouch: true, ...options,
  });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    localStorage.setItem('tap-tempo-v2:onboarding:v1', JSON.stringify({ optedOut: true }));
  });
  return page;
}

async function capture(page, name) {
  if (screenshots) await page.screenshot({ path: join(screenshots, `${name}.png`) });
}

async function startup(reducedMotion) {
  const page = await mobile(360, 800, { reducedMotion });
  try {
    // Neither application initialization nor JS cleanup is available yet.
    // CSS alone must show the splash and let it expire.
    await page.route(/\/js\/(?:main|splash)\.js$/, (route) => route.abort());
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const splash = page.locator('#startup-splash');
    const style = await splash.evaluate((el) => ({
      duration: getComputedStyle(el).animationDuration,
      imageAnimation: getComputedStyle(el.querySelector('img')).animationName,
      pointerEvents: getComputedStyle(el).pointerEvents,
    }));
    assert.deepEqual(style, {
      duration: reducedMotion === 'reduce' ? '0.18s' : '0.95s',
      imageAnimation: reducedMotion === 'reduce' ? 'none' : 'splash-pulse',
      pointerEvents: 'none',
    });
    if (reducedMotion === 'no-preference') {
      assert.equal(await splash.isVisible(), true);
      await capture(page, 'startup-360x800');
    }
    await splash.waitFor({ state: 'hidden' });
  } finally {
    await page.close();
  }
}

async function checkFooter(page, above, bottomInset) {
  const footer = await page.locator('.app-footer').boundingBox();
  const button = await page.getByRole('button', { name: 'About TapTempo' }).boundingBox();
  const link = await page.locator('.experiment-link a').boundingBox();
  const content = await page.locator(above).boundingBox();
  const viewport = page.viewportSize();
  assert.ok(Math.abs(button.x + button.width / 2 - viewport.width / 2) <= 1);
  assert.ok(footer.y >= content.y + content.height - 1);
  assert.ok(button.y + button.height <= viewport.height - bottomInset);
  assert.ok(link.x >= button.x + button.width);
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.equal(scrollWidth, viewport.width);
}

async function aboutFlow(width, height, bottomInset) {
  const page = await mobile(width, height, { reducedMotion: 'reduce' });
  const errors = [];
  const requests = [];
  page.on('pageerror', (error) => errors.push(error));
  page.on('request', (request) => requests.push([request.method(), request.url()]));
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: bottomInset } });
    await page.goto(url);
    const splash = page.locator('#startup-splash');
    const brand = page.getByRole('button', { name: 'About TapTempo' });
    const about = page.getByRole('dialog', { name: 'About TapTempo' });
    await splash.waitFor({ state: 'hidden' });
    await brand.locator('img').evaluate((image) => image.decode());
    await page.locator('link[rel="icon"], link[rel="apple-touch-icon"]').evaluateAll((icons) =>
      Promise.all(icons.map((icon) => {
        const image = new Image();
        image.src = icon.href;
        return image.decode();
      })));
    await checkFooter(page, '#history', bottomInset);
    await capture(page, `tap-${width}x${height}`);

    // A real Tap series and a reference must survive About, even when a
    // contextual pedal or the reset shortcut is pressed inside the dialog.
    for (let count = 0; count < 4; count++) {
      if (count) await page.waitForTimeout(420);
      await page.keyboard.press('ArrowDown');
    }
    await page.waitForFunction(() => document.querySelector('#series-list .series-row'));
    const snapshot = () => page.evaluate(() => ({
      reading: document.querySelector('#bpm').textContent,
      reference: document.querySelector('#reference').textContent,
      history: document.querySelector('#series-list').textContent,
      graph: document.querySelector('#graph').toDataURL(),
    }));
    const previous = await snapshot();
    const start = requests.length;
    await brand.tap();
    await about.waitFor();
    await page.waitForFunction((expected) => document.querySelector('#about-version').textContent === expected, version);
    assert.deepEqual(requests.slice(start), [['GET', new URL('package.json', url).href]]);
    for (const key of ['r', 'a', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'g']) {
      await page.keyboard.press(key);
    }
    await capture(page, `about-${width}x${height}`);
    await about.getByRole('button', { name: 'Close', exact: true }).tap();
    await about.waitFor({ state: 'hidden' });
    assert.deepEqual(await snapshot(), previous);
    assert.deepEqual(requests.slice(start), [['GET', new URL('package.json', url).href]]);

    await brand.focus();
    await page.keyboard.press('Enter');
    await about.waitFor();
    await page.keyboard.press('Escape');
    await about.waitFor({ state: 'hidden' });
    assert.equal(await brand.evaluate((el) => el === document.activeElement), true);

    await page.keyboard.press('ArrowRight');
    await page.locator('#metro').waitFor();
    await splash.waitFor({ state: 'hidden' });
    await checkFooter(page, '#metro-controls', bottomInset);
    await capture(page, `metronome-${width}x${height}`);
    const bpm = await page.locator('#metro-bpm').textContent();
    await page.keyboard.press('ArrowUp');
    await page.locator('#metro-play.playing').waitFor();
    await brand.tap();
    await about.waitFor();
    await page.keyboard.press('ArrowDown'); // would stop a playing metronome
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#metro-play.playing').count(), 1);
    // Exercise the dialog's native close-request path separately from
    // Escape. A physical Android Back press still needs device verification.
    await about.evaluate((dialog) => dialog.requestClose());
    await about.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#metro-bpm').textContent(), bpm);
    assert.equal(await page.locator('#metro-play.playing').isVisible(), true);
    await page.keyboard.press('ArrowDown');
    await page.locator('#metro-play.playing').waitFor({ state: 'detached' });
    await page.locator('#settings-button').tap();
    await page.locator('#settings-dialog[open]').waitFor();
    await splash.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function autoContinues() {
  const page = await mobile(360, 800, { reducedMotion: 'reduce' });
  try {
    await page.addInitScript(() => {
      window.micOpens = 0;
      navigator.mediaDevices.getUserMedia = async () => {
        window.micOpens++;
        const source = new AudioContext();
        const stream = source.createMediaStreamDestination().stream;
        window.micTrack = stream.getAudioTracks()[0];
        return stream;
      };
    });
    await page.route(/cdn\.jsdelivr\.net\/npm\/realtime-bpm-analyzer@/, (route) => route.fulfill({
      contentType: 'application/javascript',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: `export function createRealtimeBpmAnalyzer(context) {
        return { input: context.createGain(), on() {}, stop() {} };
      }`,
    }));
    await page.goto(url);
    await page.locator('#auto-toggle').tap();
    await page.locator('#auto-toggle[aria-pressed="true"]').waitFor();
    await page.getByRole('button', { name: 'About TapTempo' }).tap();
    const about = page.getByRole('dialog', { name: 'About TapTempo' });
    await about.waitFor();
    await page.keyboard.press('a');
    await about.getByRole('button', { name: 'Close', exact: true }).tap();
    assert.deepEqual(await page.evaluate(() => [window.micOpens, window.micTrack.readyState]), [1, 'live']);
    await page.keyboard.press('a');
    await page.waitForFunction(() => window.micTrack.readyState === 'ended');
  } finally {
    await page.close();
  }
}

try {
  await startup('no-preference');
  await startup('reduce');
  await aboutFlow(360, 800, 24);
  await aboutFlow(320, 660, 0);
  await autoContinues();
  console.log('Startup, About, Tap/Auto/Metronome state, shortcuts, and 320/360px mobile layout passed');
} finally {
  await browser.close();
}
