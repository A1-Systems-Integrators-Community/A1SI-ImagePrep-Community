// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Writes manifest/seeds.json: the proof library's sources that are not on Wikimedia Commons, each with the URL it
 * comes from and its license. `library.mjs fetch` downloads what is missing and pins the SHA-256 of each file in
 * manifest/sources.json, the same as for a Commons image.
 *
 *   node e2e/proofs/tools/seed-direct.mjs
 *
 *  - Photographs by the U.S. Fish and Wildlife Service and the U.S. Geological Survey (public domain). The title, the credit, the
 *    terms and the address of the original are read from the agency's own page; a page that does not say "Public Domain" stops the tool.
 *  - NASA images (public domain, NASA media usage guidelines), found through NASA's own image API.
 */
import path from 'node:path';
import { strip } from './lib/commons.mjs';
import { getJson, getText, head } from './lib/http.mjs';
import { MANIFESTS, writeJson } from './lib/manifest.mjs';
import { contrib } from './lib/module.mjs';

const seeds = [];
const add = (entry) => {
  if (seeds.some((s) => s.id === entry.id)) throw new Error(`duplicate seed ${entry.id}`);
  seeds.push(entry);
};

// -- Federal agencies ---------------------------------------------------------------------------------------------
// The originals of the small lossless pictures (plan.mjs, "lossless"). Chosen by eye: varied in subject, light, color and
// texture, with nobody recognizable in them. The order counts: a scenario that takes the first n gets different kinds of
// picture, and the first three have detail across the middle that a small copy can still hold (not foliage), where the upscale proof
// cuts its piece. The number in an id is the place here: after a change of the order, remove the entries that moved from
// sources.json and fetch them again (scripts/tests/test_proofs_manifest.py compares the two).
const FEDERAL = [
  ['usfws', 'green-iguana-profile', 'wildlife'],
  ['usfws', 'great-river-road-interpretive-center', 'architecture'],
  ['usfws', 'brook-trout-seneca-creek-wv-0', 'underwater'],
  ['usfws', 'beautiful-fall-scenery-rock-creek-road-leading-chattahoochee-forest-national-fish-hatchery', 'landscape'],
  ['usfws', 'river-and-bluffs-driftless-area-wisconsin', 'landscape'],
  ['usgs', 'colorado-river-marble-canyon-arizona', 'landscape'],
  ['usfws', 'pixie-cups-lichen', 'macro'],
  ['usfws', 'oregon-silverspot-butterfly-1', 'macro'],
  ['usfws', 'sitka-black-tailed-deer-fireweed', 'wildlife'],
  ['usfws', 'bristle-thighed-curlew', 'wildlife'],
  ['usgs', 'healthy-coral-reef-tumon-bay-marine-preserve', 'underwater'],
  ['usfws', 'lost-kame-marsh-hackmatack-national-wildlife-refuge-illinois', 'landscape'],
  ['usfws', 'wood-duck-hen-and-family', 'wildlife'],
  ['usfws', 'new-england-aster-bloom', 'flora'],
  ['usgs', 'may-6-2025-north-vent-lava-fountaining-kilauea-volcano', 'low-light'],
  ['usfws', 'common-moorhen-and-blue-winged-teal-pair', 'wildlife'],
  ['usfws', 'gray-wolf-12', 'wildlife'],
  ['usfws', 'hummingbird-clearwing-moth-wild-bergamot', 'macro'],
  ['usfws', 'sunrise-jackson-national-fish-hatchery', 'low-light'],
  ['usgs', 'three-arctic-terns-sitting-a-log-prince-william-sound', 'wildlife'],
  ['usfws', 'ennis-visitor-centerjpg', 'architecture'],
  ['usfws', 'glnfh-hatchery-buildingpng', 'architecture'],
  ['usfws', 'narrow-leaved-coneflower-0', 'flora'],
  ['usgs', 'hawaii-amakihi-chlorodrepanis-virens', 'wildlife'],
];
const AGENCIES = {
  usfws: {
    page: 'https://www.fws.gov/media/',
    author: 'U.S. Fish and Wildlife Service',
    terms: /Usage Rights\/License<\/div>\s*<div[^>]*>([^<]*)</,
    credit: /Photo By\/Credit<\/div>([\s\S]*?)<\/div>/,
    original: /<a href="([^"]+)"[^>]*>Original \(/,
  },
  usgs: {
    page: 'https://www.usgs.gov/media/images/',
    author: 'U.S. Geological Survey',
    terms: /<h3>Sources\/Usage<\/h3>[\s\S]*?<p>([^<]*)</,
    // The photographer's field, or the end of the caption where there is none
    credit: /field-contacts-title">Photographer<[\s\S]*?<h4>([\s\S]*?)<\/h4>|USGS photo by ([^<"&]+?)\.?\s*(?:&nbsp;|[<"])/,
    original: /<a [^>]*href='([^']+)'>Original</,
  },
};
for (const [i, [name, slug, subject]] of FEDERAL.entries()) {
  const agency = AGENCIES[name];
  const page = `${agency.page}${slug}`;
  const html = await getText(page);
  const terms = strip(agency.terms.exec(html)?.[1] ?? '');
  if (!/^public domain\.?$/i.test(terms)) throw new Error(`${page} does not say it is in the public domain (it says "${terms}")`);
  const credit = agency.credit.exec(html);
  const author = strip(credit?.[1] ?? credit?.[2] ?? '');
  const url = agency.original.exec(html)?.[1];
  if (!url) throw new Error(`${page}: no address of the original`);
  const ext = path.extname(new URL(url).pathname).slice(1).toLowerCase();
  add({
    id: `federal-${String(i + 1).padStart(2, '0')}`,
    bucket: 'federal',
    tier: 'prosumer',
    format: ext === 'jpg' ? 'jpeg' : ext,
    ext,
    // "base": the lossless copies are made from it; a scenario uses the copy.
    tags: ['photo', subject, 'public-domain', 'base'],
    origin: { type: name, url, page, title: strip(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? slug) },
    license: { name: 'Public domain (work of the U.S. federal government)', url: page, author: author && author !== 'USGS' ? author : agency.author },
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
        license: { name: 'NASA media (public domain; NASA Media Usage Guidelines)', url: 'https://www.nasa.gov/nasa-brand-center/images-and-media/', author: data.center ? `NASA (${data.center})` : 'NASA' },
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
