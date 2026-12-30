// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Builds the desktop icon set in desktop/build/icons/ from the page's icon (frontend/public/favicon.svg). Run by hand
// after the art changes, then commit the output:
//
//   node desktop/tools/make-icons.mjs        (needs `make engine-install` for sharp, and macOS for iconutil)
//
//   icon.icns          macOS: the tile inset to Apple's 824/1024 grid with a soft shadow, via `iconutil`
//   icon.ico           Windows: 16/24/32/48/64/128/256 PNG frames, full-bleed tile
//   png/NxN.png        Linux (electron-builder's icon directory) and the window icon: 16..512 and 1024, full-bleed
//   tray/              macOS's menu bar icon, 18 and 36 px: black and see-through, coloured by the system ("Template")
//   dock.png           the dev Dock icon on macOS (512, inset like the icns)
//
// At 32 px and below the mark is a single card (the fan turns to mud at that size).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const out = path.join(root, 'desktop', 'build', 'icons');
const sharp = createRequire(path.join(root, 'engine', 'package.json'))('sharp');

const FULL = fs.readFileSync(path.join(root, 'frontend', 'public', 'favicon.svg'));
// The single-card mark on the same rounded tile.
const SMALL =
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="#1010C0"/><stop offset="55%" stop-color="#00007B"/><stop offset="100%" stop-color="#00004E"/>
  </linearGradient></defs>
  <rect width="1024" height="1024" rx="225" ry="225" fill="url(#g)"/>
  <rect x="192" y="262" width="640" height="500" rx="64" fill="#FFFFFF"/>
  <polygon points="252,682 432,462 522,564 592,486 772,682" fill="#00007B"/>
  <circle cx="652" cy="382" r="76" fill="#00D4FF"/>
</svg>`);

// The same card for macOS's menu bar: a shape, no colour. The picture is cut out of the card.
const TRAY =
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="36" height="36">
  <mask id="m">
    <rect x="2" y="6" width="32" height="24" rx="5" fill="#fff"/>
    <polygon points="6,26 14.5,15 19.5,20.5 23,17 30,26" fill="#000"/>
    <circle cx="25" cy="12.5" r="2.8" fill="#000"/>
  </mask>
  <rect width="36" height="36" fill="#000" mask="url(#m)"/>
</svg>`);

const png = { compressionLevel: 9, palette: true, quality: 95, effort: 10 };

async function tile(size) {
  const svg = size <= 32 ? SMALL : FULL;
  return sharp(svg, { density: Math.max(72, ((72 * size * 2) / 1024) * 4) })
    .resize(size, size)
    .png(png)
    .toBuffer();
}

// Apple's grid: the tile is 824 of 1024, centred, with a soft shadow below it.
async function inset(size) {
  if (size <= 32) return tile(size);
  const art = Math.round((size * 824) / 1024);
  const pad = Math.floor((size - art) / 2);
  const svg = FULL;
  const body = await sharp(svg, { density: 288 }).resize(art, art).png().toBuffer();
  const shadow = await sharp(body)
    .ensureAlpha()
    .linear([0, 0, 0, 0.35], [0, 0, 0, 0])
    .blur(Math.max(1, size / 90))
    .toBuffer();
  return sharp({
    create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([
      { input: shadow, left: pad, top: pad + Math.round(size / 100) },
      { input: body, left: pad, top: pad },
    ])
    .png(png)
    .toBuffer();
}

function ico(frames) {
  const head = Buffer.alloc(6 + 16 * frames.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(frames.length, 4);
  let offset = head.length;
  frames.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    head[at] = size === 256 ? 0 : size;
    head[at + 1] = size === 256 ? 0 : size;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(data.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...frames.map((f) => f.data)]);
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'png'), { recursive: true });

for (const size of [16, 32, 48, 64, 128, 256, 512, 1024]) {
  fs.writeFileSync(path.join(out, 'png', `${size}x${size}.png`), await tile(size));
}
fs.mkdirSync(path.join(out, 'tray'));
for (const [name, size] of [
  ['trayTemplate', 18],
  ['trayTemplate@2x', 36],
]) {
  const icon = sharp(TRAY, { density: 288 }).resize(size, size).png({ compressionLevel: 9 });
  fs.writeFileSync(path.join(out, 'tray', `${name}.png`), await icon.toBuffer());
}
const frames = [];
for (const size of [16, 24, 32, 48, 64, 128, 256]) frames.push({ size, data: await tile(size) });
fs.writeFileSync(path.join(out, 'icon.ico'), ico(frames));
fs.writeFileSync(path.join(out, 'dock.png'), await inset(512));

const set = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-iconset-')) + '/icon.iconset';
fs.mkdirSync(set);
for (const [name, size] of [
  ['icon_16x16', 16],
  ['icon_16x16@2x', 32],
  ['icon_32x32', 32],
  ['icon_32x32@2x', 64],
  ['icon_128x128', 128],
  ['icon_128x128@2x', 256],
  ['icon_256x256', 256],
  ['icon_256x256@2x', 512],
  ['icon_512x512', 512],
  ['icon_512x512@2x', 1024],
]) {
  fs.writeFileSync(path.join(set, `${name}.png`), await inset(size));
}
execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(out, 'icon.icns')]);
fs.rmSync(path.dirname(set), { recursive: true, force: true });
for (const f of fs.readdirSync(out, { recursive: true })) {
  const p = path.join(out, f);
  if (fs.statSync(p).isFile()) console.log(String(fs.statSync(p).size).padStart(8), f);
}
