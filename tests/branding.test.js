import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const html = read('index.html');
const manifest = JSON.parse(read('manifest.json'));

function pngSize(path) {
  const file = readFileSync(new URL(path, root));
  assert.equal(file.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', path);
  return `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`;
}

assert.equal(manifest.name, 'TapTempo');
assert.equal(manifest.short_name, 'TapTempo');
assert.equal(manifest.theme_color, '#0d1117');
assert.equal(manifest.background_color, manifest.theme_color);
for (const icon of manifest.icons) assert.equal(pngSize(icon.src), icon.sizes);
assert.ok(manifest.icons.some(({ sizes, purpose }) => sizes === '192x192' && purpose === 'any'));
const standard = manifest.icons.find(({ sizes, purpose }) => sizes === '512x512' && purpose === 'any');
const maskable = manifest.icons.find(({ purpose }) => purpose === 'maskable');
assert.ok(standard && maskable && standard.src !== maskable.src);
for (const [, path] of html.matchAll(/(?:src|href)="(\.\/assets\/branding\/[^"]+)"/g)) {
  if (path.endsWith('.png')) pngSize(path);
  else assert.match(read(path), /<svg\b[^>]*viewBox=/);
}
assert.equal(pngSize('assets/branding/apple-touch-icon.png'), '180x180');
assert.equal(pngSize('assets/branding/ios-icon-1024.png'), '1024x1024');
for (const quadrant of ['icon', 'symbol', 'stacked', 'horizontal']) {
  assert.equal(pngSize(`assets/branding/quadrants/${quadrant}.png`), '512x512');
}

for (const [module, library, pattern, license, notice] of [
  ['autoBpm', 'realtime-bpm-analyzer', /realtime-bpm-analyzer@([\d.]+)\//, 'Apache-2.0', 'Apache License'],
  ['onboarding', 'driver.js', /DRIVER_VERSION = '([\d.]+)'/, 'MIT', 'Copyright (c) Kamran Ahmed'],
]) {
  const [, pin] = read(`js/${module}.js`).match(pattern);
  const noticePath = `assets/licenses/${library}-${pin}.txt`;
  assert.ok(html.includes(`./${noticePath}`));
  assert.ok(html.includes(`${license} license`));
  assert.ok(read(noticePath).includes(notice));
}

const repo = 'https://github.com/peterkleintdc/tap-tempo-v2';
const about = html.match(/<dialog id="about-dialog"[\s\S]+?<\/dialog>/)[0];
const feedback = [...about.matchAll(/href="([^"]+)"/g)].map(([, href]) => href)
  .filter((href) => href.startsWith(repo));
assert.deepEqual(feedback, [
  `${repo}/issues/new?template=bug_report.yml`, `${repo}/issues/new?template=feature_request.yml`,
  `${repo}/issues`, repo,
]);
for (const href of feedback.slice(0, 2)) {
  const template = new URL(href).searchParams.get('template');
  assert.match(read(`.github/ISSUE_TEMPLATE/${template}`), /^body:\n/m);
}
console.log('Branding assets, license pins, and GitHub issue links passed');
