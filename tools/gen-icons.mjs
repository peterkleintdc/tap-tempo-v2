/**
 * Regenerates the bundled PNG icons (icons/*.png) — pure Node, the only
 * dependency is node:zlib. There is no icon source file other than this
 * script: the drawing (dark background, green ring, white tap-dot) lives
 * HERE, so change it and re-run:
 *
 *     node tools/gen-icons.mjs
 *
 * WHY this exists as code: the repo has no build step, but binary assets
 * must still be reproducible — a one-off image editor on one machine is
 * exactly the kind of undocumented magic future agents/maintainers suffer
 * from. The PNG encoder is ~40 lines (IHDR/IDAT/IEND chunks + CRC32).
 * apple-touch-icon.png is 180×180 because iOS requires PNG (it ignores
 * SVG) for the home-screen icon used by "Add to Home Screen".
 */

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
const SIZES = [
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 }, // manifest: any + maskable source
  { file: 'apple-touch-icon.png', size: 180 }, // iOS home screen
];

// --- minimal PNG encoder -------------------------------------------------

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
};

function png(size) {
  const bg = [13, 17, 23, 255]; // #0d1117 — theme background
  const green = [46, 160, 67, 255]; // #2ea043 — verdict green
  const white = [240, 246, 252, 255];
  const cx = size / 2;
  const cy = size / 2;
  const ringR = size * 0.36;
  const ringW = size * 0.09;
  const dotR = size * 0.13;

  const raw = Buffer.alloc(size * (1 + size * 4)); // rows: 1 filter byte + RGBA
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type: none
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      let color = bg;
      if (Math.abs(d - ringR) <= ringW / 2) color = green;
      if (d <= dotR) color = white;
      const p = rowStart + 1 + x * 4;
      raw[p] = color[0];
      raw[p + 1] = color[1];
      raw[p + 2] = color[2];
      raw[p + 3] = color[3];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- generate ------------------------------------------------------------

mkdirSync(OUT_DIR, { recursive: true });
for (const { file, size } of SIZES) {
  writeFileSync(join(OUT_DIR, file), png(size));
  console.log(`wrote icons/${file} (${size}x${size})`);
}
