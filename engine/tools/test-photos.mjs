// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Makes the test photographs of `engine/conformance/fixtures/`: `node engine/tools/test-photos.mjs --out <dir>`.
// Every picture is made here from a source whose licence allows it, fetched from its own site and checked against a
// SHA-256 pinned below:
//   - the Kodak Lossless True Color Image Suite (https://r0k.us/graphics/kodak/, whose owner understands that Kodak
//     released it for unrestricted usage: SOURCES.md), and
//   - NASA photographs (a work of the US federal government: public domain; https://images.nasa.gov).
// A "trait" photograph (hazy, underexposed, ...) is a source with one documented degradation applied by the recipes below,
// so the trait is known; the result keeps its source's terms. Portraits are NASA's official astronaut portraits, cropped square.
// The output is JPEG quality 85 without metadata, like the files it replaces. Sources are cached in `.cache/test-photos/`
// (gitignored). The recorded data that depends on these files (`conformance/pixels`, `cv`, the scoring corpus, the upscale
// references) is recorded from them; see engine/conformance/fixtures/SOURCES.md.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cache = path.join(root, '.cache', 'test-photos');

const kodak = (n, sha256) => ({
  url: `https://r0k.us/graphics/kodak/kodak/kodim${n}.png`,
  file: `kodim${n}.png`,
  sha256,
});
const nasa = (id, sha256) => ({
  url: `https://images-assets.nasa.gov/image/${id}/${id}~large.jpg`,
  file: `${id}.jpg`,
  sha256,
});

export const SOURCES = {
  kodim03: kodak('03', 'e25ca1ff2f0c0cb5fdfd5f9b0a0bb21ac4c3de3c84a67f35b09a85d3306249db'),
  kodim07: kodak('07', 'b77d3f006f42414bb242222e0482e750c0fb9e5ee8d4bed2f6f11c5605fe54a4'),
  kodim08: kodak('08', 'ba23983c76b4832ee0e8af0592664756841a16779acd69f792e268fb6d13d6e7'),
  kodim13: kodak('13', 'bc34a3ce58dea09dce1704c997171602de90cb34d0c8503a988b77f473d39b08'),
  kodim16: kodak('16', 'a89c7268ccd4718ba424a99fc4643c572cf692ca6eae887185ceb4e9f11d2e54'),
  kodim20: kodak('20', '3b46c71e3b92a563820ba32936be8330c586c41f938efd94be938386aae4328a'),
  kodim21: kodak('21', 'ac958597c82073f6bb65129c68f72b651db5b9efd82e11547d07350214bc268b'),
  kodim23: kodak('23', 'e3111a2fd4da24af15d6459ef9eacfe54106b38e27b4a21821b75c3f5d2d5baf'),
  wilcutt: nasa(
    'jsc2003e41874',
    '5346e6113cca7264f4b627e0d196b121b5bf7eb683d7b7e860b8e3103ee44dec',
  ),
  anderson: nasa(
    'jsc2010e013041',
    '6cb76a878557b357a15c1e76c9644fa853dbb315192b43709d41edc0c7810b58',
  ),
  glenn: nasa('S62-05540', '9293416ff041d5ddc553235752397ad31d1fed1799cc30af3a9d14f1dea71314'),
  engle: nasa('S81-34642', '552eba5133af744ecdea189b0e4346de48e4b09f23cc00af90f9d76d2edfa336'),
  covey: nasa('s85-31767', 'bba2ac02f68d20a6692ceb563854444bbb6c406c58bf42e3575574f25aeb5a47'),
  crew61a: nasa('61a-117-0019', '2f42ce30f57f7ef703347c5425eaea7d9185aa87442ce78198a11269c7359d69'),
};

/** mulberry32: a small seeded generator, so the noise is the same on every run. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function fetchSource(key) {
  const s = SOURCES[key];
  const file = path.join(cache, s.file);
  const check = (bytes) => {
    const sum = createHash('sha256').update(bytes).digest('hex');
    if (sum !== s.sha256)
      throw new Error(`${s.file}: SHA-256 ${sum} is not the pinned ${s.sha256}`);
  };
  if (existsSync(file)) {
    check(readFileSync(file));
    return file;
  }
  const res = await fetch(s.url, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; fixture-fetch)' },
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`${s.url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  check(bytes); // before the file is kept, so a wrong answer is not found in the cache next time
  mkdirSync(cache, { recursive: true });
  writeFileSync(file, bytes);
  return file;
}

/**
 * The source as 8-bit RGB, optionally cut to `crop` ({left, top, width, height}) and scaled to `width` (and `height`,
 * else the aspect ratio is kept). The scaling is the only resampling a picture goes through.
 */
async function load(key, { crop, width, height } = {}) {
  let img = sharp(await fetchSource(key)).removeAlpha();
  if (crop) img = img.extract(crop);
  if (width)
    img = img.resize({ width, height, fit: height ? 'fill' : 'inside', kernel: 'lanczos3' });
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** Applies `fn(r, g, b, x, y, w, h)` -> [r, g, b] to every pixel (values 0 to 255, in the picture's own gamma). */
function map({ data, w, h }, fn) {
  const out = new Uint8Array(data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const [r, g, b] = fn(data[i], data[i + 1], data[i + 2], x, y, w, h);
      out[i] = Math.round(clamp(r));
      out[i + 1] = Math.round(clamp(g));
      out[i + 2] = Math.round(clamp(b));
    }
  }
  return { data: out, w, h };
}

const toLinear = (v) => (v / 255) ** 2.2;
const fromLinear = (v) => 255 * Math.max(0, Math.min(1, v)) ** (1 / 2.2);

/** Exposure by a linear-light gain, as a camera's exposure would change it (and clip). */
const gain = (img, g) =>
  map(img, (r, gr, b) => [
    fromLinear(toLinear(r) * g),
    fromLinear(toLinear(gr) * g),
    fromLinear(toLinear(b) * g),
  ]);

export const RECIPES = {
  // Every trait photograph is scaled once to the size of the photograph it replaced (800 px wide), and then degraded
  // A scene seen through haze: the contrast is lowered towards a pale grey-blue, more towards the top of the frame
  'hazy_landscape.jpg': async () =>
    map(
      await load('kodim16', {
        crop: { left: 0, top: 40, width: 768, height: 432 },
        width: 800,
        height: 450,
      }),
      (r, g, b, x, y, w, h) => {
        const t = 0.36 + 0.24 * (y / h);
        return [r * t + 208 * (1 - t), g * t + 214 * (1 - t), b * t + 224 * (1 - t)];
      },
    ),
  // Two and a half stops under
  'underexposed.jpg': async () =>
    gain(
      await load('kodim13', {
        crop: { left: 43, top: 0, width: 683, height: 512 },
        width: 800,
        height: 600,
      }),
      0.16,
    ),
  // A strong warm cast: red up, blue down
  'color_cast_warm.jpg': async () =>
    map(
      await load('kodim21', {
        crop: { left: 0, top: 3, width: 768, height: 505 },
        width: 800,
        height: 526,
      }),
      (r, g, b) => [r * 1.3 + 8, g * 0.98, b * 0.62],
    ),
  // Two stops over: the bright parts are clipped
  'overexposed_bright.jpg': async () => gain(await load('kodim20', { width: 800, height: 533 }), 4),
  // A dark scene with sensor noise: three stops under, then Gaussian noise of 14 levels (seeded)
  'noisy_lowlight.jpg': async () => {
    const rand = rng(20261223);
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
    return map(gain(await load('kodim08', { width: 800, height: 533 }), 0.12), (r, g, b) => [
      r + 14 * gauss(),
      g + 14 * gauss(),
      b + 14 * gauss(),
    ]);
  },
  // Faded colour: saturation to 40%, blacks lifted, a yellow tint
  'faded_vintage.jpg': async () =>
    map(await load('kodim03', { width: 800, height: 533 }), (r, g, b) => {
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const f = (v) => 38 + (l + (v - l) * 0.4) * 0.72;
      return [f(r) + 8, f(g) + 4, f(b) - 6];
    }),
  // Fine feather detail with an interference pattern: two gratings that beat (a moire) multiplied over it
  'moire_feathers.jpg': async () =>
    map(await load('kodim23', { width: 800, height: 533 }), (r, g, b, x, y) => {
      const m =
        0.8 +
        0.2 *
          Math.cos(2 * Math.PI * (0.43 * x + 0.12 * y)) *
          Math.cos(2 * Math.PI * (0.4 * x + 0.17 * y));
      return [r * m, g * m, b * m];
    }),
  // Darkened corners, as a wide lens gives: the light falls off with the distance from the centre
  'vignetted_lens.jpg': async () =>
    map(await load('kodim07', { width: 800, height: 533 }), (r, g, b, x, y, w, h) => {
      const d = Math.hypot((x - w / 2) / (w / 2), (y - h / 2) / (h / 2)) / Math.SQRT2;
      const k = Math.max(0.02, 1 - d ** 1.8);
      return [r * k, g * k, b * k];
    }),
  // NASA's official portraits of astronauts, cut square above the waist, 800 px
  'portrait_1.jpg': () =>
    load('wilcutt', { crop: { left: 0, top: 0, width: 1536, height: 1536 }, width: 800 }),
  'portrait_2.jpg': () =>
    load('anderson', { crop: { left: 0, top: 0, width: 1536, height: 1536 }, width: 800 }),
  'portrait_3.jpg': () =>
    load('glenn', { crop: { left: 0, top: 0, width: 1509, height: 1509 }, width: 800 }),
  'portrait_4.jpg': () =>
    load('engle', { crop: { left: 0, top: 0, width: 1536, height: 1536 }, width: 800 }),
  'portrait_5.jpg': () =>
    load('covey', { crop: { left: 0, top: 0, width: 1536, height: 1536 }, width: 800 }),
  // A crew of eight, 800 px wide
  'group_scene.jpg': () =>
    load('crew61a', { crop: { left: 0, top: 0, width: 1920, height: 1242 }, width: 800 }),
};

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  if (at < 0 || !args[at + 1]) {
    console.error('usage: node engine/tools/test-photos.mjs --out <folder>');
    process.exit(64);
  }
  const out = path.resolve(args[at + 1]);
  mkdirSync(out, { recursive: true });
  for (const [name, recipe] of Object.entries(RECIPES)) {
    const { data, w, h } = await recipe();
    const jpeg = await sharp(data, { raw: { width: w, height: h, channels: 3 } })
      .jpeg({ quality: 85 })
      .toBuffer();
    writeFileSync(path.join(out, name), jpeg);
    console.log(
      `${name} ${w}x${h} ${jpeg.length} bytes sha256 ${createHash('sha256').update(jpeg).digest('hex')}`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
