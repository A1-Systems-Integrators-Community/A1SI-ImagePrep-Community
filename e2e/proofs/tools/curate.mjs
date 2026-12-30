// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Picks the proof library's Wikimedia Commons images from manifest/buckets.json and pins them in
 * manifest/sources.json (URL, licence, author, SHA-1 from Commons, SHA-256 of the bytes downloaded, size).
 *
 *   node e2e/proofs/tools/curate.mjs [--bucket <id>] [--dry-run]
 *
 * It only ever adds: an entry already in sources.json is kept as it is, so the library stays what was pinned and a
 * change on Commons cannot change it. A bucket with fewer entries than its `count` is filled up. Selection is
 * deterministic for a given state of Commons: candidates are ordered by their SHA-1, one per author, and must pass the
 * bucket's filters and a free licence. Nothing is picked that is not free to copy for testing (see commons.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import { categoryFiles, filesOfType, usable } from './lib/commons.mjs';
import { LIBRARY, MANIFESTS, readJson, readManifests, upsertSources } from './lib/manifest.mjs';
import { contrib, toolsFor } from './lib/module.mjs';
import { download, getJson } from './lib/http.mjs';

const args = process.argv.slice(2);
const flag = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const dryRun = args.includes('--dry-run');
const only = flag('bucket');

const sources = readManifests('sources.json');
const buckets = MANIFESTS.flatMap(({ dir }) => readJson(path.join(dir, 'buckets.json'), { buckets: [] }).buckets);

/** By MIME type: the extension a file gets and the format its entry says. */
const FILE_TYPES = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png', 'png'],
  'image/webp': ['webp', 'webp'],
  'image/tiff': ['tif', 'tiff'],
  'image/gif': ['gif', 'gif'],
  'image/bmp': ['bmp', 'bmp'],
  'image/svg+xml': ['svg', 'svg'],
  'application/pdf': ['pdf', 'pdf'],
  ...contrib.fileTypes,
};

function save(entry) {
  upsertSources([entry]);
}

/** Subcategories of a category (titles), one level. */
async function subcategories(category) {
  const out = [];
  let cont = {};
  for (;;) {
    const url = `https://commons.wikimedia.org/w/api.php?${new URLSearchParams({ format: 'json', formatversion: '2', action: 'query', list: 'categorymembers', cmtitle: category, cmtype: 'subcat', cmlimit: '200', ...cont })}`;
    const j = await getJson(url);
    out.push(...(j.query?.categorymembers ?? []).map((m) => m.title));
    if (!j.continue) break;
    cont = j.continue;
  }
  return out;
}

async function candidatesOf(bucket) {
  const seen = new Set();
  const files = [];
  const walk = async (category, depth) => {
    if (seen.has(category)) return;
    seen.add(category);
    for (const f of await categoryFiles(category, bucket.perCategory ?? 120)) files.push({ ...f, category });
    if (depth > 0) for (const sub of (await subcategories(category)).slice(0, bucket.subcategories ?? 25)) await walk(sub, depth - 1);
  };
  for (const category of bucket.categories ?? []) await walk(category, bucket.depth ?? 0);
  if (bucket.ofType) {
    const { mime, minBytes, maxBytes, limit } = bucket.ofType;
    for (const f of await filesOfType(mime, { minBytes, maxBytes, limit })) files.push({ ...f, category: `type:${mime}` });
  }
  return files;
}

const megapixels = (f) => (f.width * f.height) / 1e6;

function passes(bucket, f) {
  if (!usable(f)) return false;
  if (bucket.mime && !bucket.mime.includes(f.mime)) return false;
  if (bucket.minMP && megapixels(f) < bucket.minMP) return false;
  if (bucket.maxMP && megapixels(f) > bucket.maxMP) return false;
  if (bucket.minWidth && f.width < bucket.minWidth) return false;
  if (bucket.maxWidth && f.width > bucket.maxWidth) return false;
  if (bucket.minLongEdge && Math.max(f.width, f.height) < bucket.minLongEdge) return false;
  if (bucket.maxBytes && f.bytes > bucket.maxBytes) return false;
  if (bucket.minBytes && f.bytes < bucket.minBytes) return false;
  if (bucket.orientation === 'portrait' && f.height <= f.width) return false;
  if (bucket.orientation === 'landscape' && f.width <= f.height) return false;
  if (bucket.titleExcludes && new RegExp(bucket.titleExcludes, 'i').test(f.title)) return false;
  return true;
}

for (const bucket of buckets) {
  if (only && bucket.id !== only) continue;
  const have = sources.filter((s) => s.bucket === bucket.id);
  const need = bucket.count - have.length;
  if (need <= 0) continue;
  console.log(`[curate] ${bucket.id}: ${have.length}/${bucket.count}, looking for ${need}`);
  const taken = new Set(sources.map((s) => s.origin?.sha1).filter(Boolean));
  const authors = new Map();
  for (const s of have) authors.set(s.licence?.author, (authors.get(s.licence?.author) ?? 0) + 1);
  const pool = (await candidatesOf(bucket))
    .filter((f) => passes(bucket, f) && !taken.has(f.sha1))
    .sort((a, b) => a.sha1.localeCompare(b.sha1));
  const chosen = [];
  for (const f of pool) {
    if (chosen.length >= need) break;
    const key = f.author;
    if ((authors.get(key) ?? 0) >= (bucket.perAuthor ?? 1)) continue;
    authors.set(key, (authors.get(key) ?? 0) + 1);
    chosen.push(f);
  }
  console.log(`[curate]   ${pool.length} candidates, ${chosen.length} chosen`);
  // The next free number, after the highest in use: a gap in the numbering, or a file an interrupted run left behind, must not
  // be taken again (a download renames over its target and an upsert replaces an entry of the same id: curate only adds).
  const used = new Set(sources.map((s) => s.id));
  const onDisk = fs.existsSync(path.join(LIBRARY, 'sources')) ? fs.readdirSync(path.join(LIBRARY, 'sources')) : [];
  let n = Math.max(0, ...sources.filter((s) => s.bucket === bucket.id).map((s) => Number(/-(\d+)$/.exec(s.id)?.[1] ?? 0)));
  const free = (k) => {
    const candidate = `${bucket.id}-${String(k).padStart(2, '0')}`;
    return !used.has(candidate) && !onDisk.some((name) => name.startsWith(`${candidate}.`));
  };
  for (const f of chosen) {
    do n += 1;
    while (!free(n));
    const id = `${bucket.id}-${String(n).padStart(2, '0')}`;
    used.add(id);
    const [ext, format] = FILE_TYPES[f.mime] ?? ['bin', f.mime];
    const rel = `sources/${id}.${ext}`;
    const line = `${id}  ${f.mime}  ${f.width}x${f.height}  ${(f.bytes / 1e6).toFixed(1)} MB  ${f.licence}  ${f.title}`;
    if (dryRun) {
      console.log(`[curate]   would add ${line}`);
      continue;
    }
    const target = path.join(LIBRARY, rel);
    let got;
    try {
      got = await download(f.url, target, { maxBytes: 250 * 1024 * 1024 });
    } catch (error) {
      console.error(`[curate]   FAILED ${id}: ${error.message}`);
      used.delete(id);
      n -= 1;
      continue;
    }
    const added = {
      id,
      bucket: bucket.id,
      tier: bucket.tier,
      format,
      file: rel,
      bytes: got.bytes,
      sha256: got.sha256,
      width: f.width,
      height: f.height,
      tags: bucket.tags ?? [],
      ...(bucket.expect ? { expect: bucket.expect } : {}),
      ...toolsFor(bucket).fields?.(bucket, f),
      ...(bucket.device ? { device: bucket.device } : {}),
      origin: { type: 'wikimedia-commons', title: f.title, page: f.pageUrl, url: f.url, sha1: f.sha1, timestamp: f.timestamp },
      licence: { name: f.licence, url: f.licenceUrl, author: f.author, attributionRequired: f.attributionRequired },
    };
    sources.push(added);
    save(added);
    console.log(`[curate]   added ${line}`);
  }
}
