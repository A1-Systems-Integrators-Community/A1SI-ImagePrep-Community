// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Makes the test photographs of `engine/conformance/fixtures/`: `node engine/tools/test-photos.mjs --out <dir>`.
// Every picture is made here from a work of the US federal government, in the public domain, fetched from the agency's own
// site and checked against a SHA-256 pinned below:
//   - photographs by the National Park Service (https://npgallery.nps.gov: each one's page credits its photographer and says
//     "Public domain: Full Granting Rights"), and
//   - NASA photographs (https://images.nasa.gov).
// A "trait" photograph (hazy, underexposed, ...) is a source with one documented degradation applied by the recipes below,
// so the trait is known. Portraits are NASA's official astronaut portraits, cropped square.
// The output is JPEG quality 85 without metadata. Sources are cached in `.cache/test-photos/`
// (gitignored). `engine/tools/record-references.py` makes the pictures and the recorded data that depend on these files
// (`conformance/pixels`, `cv`, `grain`, the scoring corpus, the upscale references); see
// engine/conformance/fixtures/SOURCES.md.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cache = path.join(root, '.cache', 'test-photos');

/** NPGallery's original file; the photograph's page is https://npgallery.nps.gov/AssetDetail/<id>. */
const nps = (name, id, sha256) => ({
  url: `https://npgallery.nps.gov/GetAsset/${id}/original.jpg`,
  file: `nps-${name}.jpg`,
  sha256,
});
const nasa = (id, sha256) => ({
  url: `https://images-assets.nasa.gov/image/${id}/${id}~large.jpg`,
  file: `${id}.jpg`,
  sha256,
});

export const SOURCES = {
  // Lamar River Valley (Neal Herbert), 14462x5314
  lamarRiver: nps(
    'lamar-river',
    'f0fdb9e6-b98e-4a8e-a816-36ceed9e4e38',
    '037d4d8e23340d76668930645fb7541a6f8ccaaec100f74595c38c1abeb48efd',
  ),
  // Gardner River (Neal Herbert), 5760x3840
  gardnerRiver: nps(
    'gardner-river',
    '022f80e3-1dd8-b71b-0be3-efc882ae0366',
    '500d98f8ed040b143c3190f6418d5cc83d5f2b1d6f2d31d93a5630272f420471',
  ),
  // Sleeping Bear Dunes National Seashore, a white lighthouse (Victoria Stauffenberg), 4032x3024
  lighthouse: nps(
    'lighthouse',
    '9bc28b6c-9b8f-4b2d-894f-6b593f7a22b4',
    '0c3fa799e925ed75c3a76b5829a6aaa7a8450bb10445996a399c592a546a1549',
  ),
  // White Sands, View from the Platform (Dana Robbins), 4000x3000
  whiteSands: nps(
    'white-sands',
    'ae38bafa-2cb9-49ac-86fc-c172b07a6b5d',
    'f92dfbcc5cf981d97135432b500aea8251a546fcc649199584080204c1357c4a',
  ),
  // Fort Yellowstone, Field Officer's Quarters (Neal Herbert), 5155x3437
  officersQuarters: nps(
    'officers-quarters',
    '9689e488-6774-46f7-b86f-3cc8e956f88d',
    '827948130a8c04cc34f4dd9d2d6fe6dcc9e260b61d290f6269f733cff53b6eb8',
  ),
  // Wildflowers at Crater Lake (National Park Service), 3648x2736
  craterLake: nps(
    'crater-lake',
    '9ec591e9-1dd8-b71b-0b6e-3366774e060f',
    '26fe8f5401dc363f09671c4f739cbca786795f933139f811771fef1d830b69a4',
  ),
  // Close up of captive great horned owl (Jim Peaco), 1784x1226
  hornedOwl: nps(
    'horned-owl',
    '0d0b662c-b268-435a-b339-7719978b5fc5',
    '4d6b5d5c9317e1e04c36b894b90d44cde464b804d30b60540038b4c74e4515d7',
  ),
  // Bison at Fort Yellowstone (Neal Herbert), 3264x2257
  fortYellowstone: nps(
    'fort-yellowstone',
    '3b2685f9-1495-4be3-87d4-081999934ede',
    '557d626f6ec4bacef88884a276344590d08ac4afc26ab60168cfdc969084f2d5',
  ),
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
  // Every trait photograph is cut to its shape, scaled down once to 800 px wide, and then degraded
  // A scene seen through haze: the contrast is lowered toward a pale gray-blue, more toward the top of the frame
  'hazy_landscape.jpg': async () =>
    map(
      await load('lamarRiver', {
        crop: { left: 3600, top: 0, width: 9447, height: 5314 },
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
      await load('gardnerRiver', {
        crop: { left: 320, top: 0, width: 5120, height: 3840 },
        width: 800,
        height: 600,
      }),
      0.16,
    ),
  // A strong warm cast: red up, blue down
  'color_cast_warm.jpg': async () =>
    map(
      await load('lighthouse', {
        crop: { left: 0, top: 200, width: 4032, height: 2651 },
        width: 800,
        height: 526,
      }),
      (r, g, b) => [r * 1.3 + 8, g * 0.98, b * 0.62],
    ),
  // Two stops over: the bright parts are clipped
  'overexposed_bright.jpg': async () =>
    gain(
      await load('whiteSands', {
        crop: { left: 0, top: 335, width: 4000, height: 2665 },
        width: 800,
        height: 533,
      }),
      4,
    ),
  // A dark scene with sensor noise: three stops under, then Gaussian noise of 14 levels (seeded)
  'noisy_lowlight.jpg': async () => {
    const rand = rng(20261223);
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
    return map(
      gain(await load('officersQuarters', { width: 800, height: 533 }), 0.12),
      (r, g, b) => [r + 14 * gauss(), g + 14 * gauss(), b + 14 * gauss()],
    );
  },
  // Faded color: saturation to 40%, blacks lifted, a yellow tint
  'faded_vintage.jpg': async () =>
    map(
      await load('craterLake', {
        crop: { left: 0, top: 306, width: 3648, height: 2430 },
        width: 800,
        height: 533,
      }),
      (r, g, b) => {
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        const f = (v) => 38 + (l + (v - l) * 0.4) * 0.72;
        return [f(r) + 8, f(g) + 4, f(b) - 6];
      },
    ),
  // Fine feather detail with an interference pattern: two gratings that beat (a moire) multiplied over it
  'moire_feathers.jpg': async () =>
    map(
      await load('hornedOwl', {
        crop: { left: 0, top: 20, width: 1784, height: 1189 },
        width: 800,
        height: 533,
      }),
      (r, g, b, x, y) => {
        const m =
          0.8 +
          0.2 *
            Math.cos(2 * Math.PI * (0.43 * x + 0.12 * y)) *
            Math.cos(2 * Math.PI * (0.4 * x + 0.17 * y));
        return [r * m, g * m, b * m];
      },
    ),
  // Darkened corners, as a wide lens gives: the light falls off with the distance from the center
  'vignetted_lens.jpg': async () =>
    map(
      await load('fortYellowstone', {
        crop: { left: 0, top: 82, width: 3264, height: 2175 },
        width: 800,
        height: 533,
      }),
      (r, g, b, x, y, w, h) => {
        const d = Math.hypot((x - w / 2) / (w / 2), (y - h / 2) / (h / 2)) / Math.SQRT2;
        const k = Math.max(0.02, 1 - d ** 1.8);
        return [r * k, g * k, b * k];
      },
    ),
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
