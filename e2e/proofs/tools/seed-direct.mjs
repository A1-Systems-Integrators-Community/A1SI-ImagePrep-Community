// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Writes manifest/seeds.json: the proof library's sources that are not on Wikimedia Commons, each with the URL it
 * comes from and its licence. `library.mjs fetch` downloads what is missing and pins the SHA-256 of each file in
 * manifest/sources.json, the same as for a Commons image.
 *
 *   node e2e/proofs/tools/seed-direct.mjs
 *
 *  - Kodak Lossless True Color Image Suite (24 PNGs; released by Kodak for unrestricted use).
 *  - NASA images (public domain, NASA media usage guidelines), found through NASA's own image API.
 */
import path from 'node:path';
import { getJson, head } from './lib/http.mjs';
import { MANIFESTS, writeJson } from './lib/manifest.mjs';
import { contrib } from './lib/module.mjs';

const seeds = [];
const add = (entry) => {
  if (seeds.some((s) => s.id === entry.id)) throw new Error(`duplicate seed ${entry.id}`);
  seeds.push(entry);
};

// -- Kodak ------------------------------------------------------------------------------------------------------
for (let n = 1; n <= 24; n++) {
  const nn = String(n).padStart(2, '0');
  add({
    id: `kodak-${nn}`,
    bucket: 'kodak',
    tier: 'prosumer',
    format: 'png',
    ext: 'png',
    tags: ['test-suite', 'lossless', 'png', 'standard-image'],
    origin: { type: 'direct', url: `https://r0k.us/graphics/kodak/kodak/kodim${nn}.png`, page: 'https://r0k.us/graphics/kodak/' },
    licence: { name: 'Released by Kodak for unrestricted usage', url: 'https://r0k.us/graphics/kodak/', author: 'Eastman Kodak Company' },
  });
}

// -- NASA ---------------------------------------------------------------------------------------------------------
const NASA = [
  ['pillars of creation hubble', 'astro'],
  ['webb first deep field SMACS 0723', 'astro'],
  ['earthrise apollo 8', 'space'],
  ['blue marble apollo 17 earth', 'space'],
  ['crab nebula hubble', 'astro'],
  ['carina nebula webb', 'astro'],
  ['juno jupiter junocam', 'space'],
  ['cassini saturn rings', 'space'],
  ['perseverance mars panorama', 'space'],
  ['international space station earth night city lights', 'space'],
  ['apollo 11 aldrin visor', 'space'],
  ['orion nebula hubble', 'astro'],
];
let nasaCount = 0;
for (const [q, tag] of NASA) {
  try {
    const found = await getJson(`https://images-api.nasa.gov/search?${new URLSearchParams({ q, media_type: 'image', page_size: '8' })}`);
    for (const item of found.collection?.items ?? []) {
      const data = item.data?.[0];
      if (!data?.nasa_id) continue;
      const files = await getJson(item.href);
      const orig = files.find((u) => /~orig\.(jpg|png|tif)$/i.test(u));
      if (!orig) continue;
      const info = await head(orig.replace('http://', 'https://'));
      if (info.status !== 200 || !info.bytes || info.bytes > 45_000_000 || info.bytes < 300_000) continue;
      const ext = orig.split('.').pop().toLowerCase();
      nasaCount += 1;
      add({
        id: `nasa-${String(nasaCount).padStart(2, '0')}`,
        bucket: 'nasa',
        tier: 'professional',
        format: ext === 'jpg' ? 'jpeg' : ext === 'tif' ? 'tiff' : ext,
        ext: ext === 'tif' ? 'tif' : ext,
        tags: ['photo', tag, 'nasa', 'space', 'public-domain'],
        origin: { type: 'nasa', url: orig.replace('http://', 'https://'), page: `https://images.nasa.gov/details/${data.nasa_id}`, nasaId: data.nasa_id, title: data.title },
        licence: { name: 'NASA media (public domain; NASA Media Usage Guidelines)', url: 'https://www.nasa.gov/nasa-brand-center/images-and-media/', author: data.center ? `NASA (${data.center})` : 'NASA' },
      });
      break;
    }
  } catch (error) {
    console.error(`[seed] NASA "${q}": ${error.message}`);
  }
}

const own = seeds.length;
await contrib.addSeeds?.(add);

const [ownFolder, addedFolder] = MANIFESTS;
writeJson(path.join(ownFolder.dir, 'seeds.json'), seeds.slice(0, own));
if (addedFolder) writeJson(path.join(addedFolder.dir, 'seeds.json'), seeds.slice(own));
const by = {};
for (const { bucket } of seeds) by[bucket] = (by[bucket] ?? 0) + 1;
console.log(`[seed] ${seeds.length} seeds: ${Object.entries(by).map(([bucket, n]) => `${n} ${bucket}`).join(', ')}`);
