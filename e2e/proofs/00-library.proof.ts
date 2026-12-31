// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The library checks itself before anything is proved with it: every pinned file is the one the manifest names, every
 * derived file is what its recipe promised (an EXIF orientation, a GPS position, an ICC profile), and the
 * library covers the formats, quality tiers and sources the proofs claim to cover. A proof run on a library that fails
 * here proves little, so this runs first and says so.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { PROFILE } from './lib/env';
import { inspect } from './lib/inspect';
import type { LibItem } from './lib/library';
import { everyItem, openLibrary, proofModule } from './lib/module';
import { customTest } from './lib/scenario';


const lib = openLibrary();
const items = everyItem();
const hash = (file: string): string => {
  const h = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      h.update(buffer.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
};

customTest('L01', 'Every pinned public source is on disk and is the file the manifest pins', 'quick', 20 * 60_000, async (rec) => {
  const sources = items.filter((i) => !i.derived && i.sha256);
  rec.record.inputs = sources.length;
  const missing = sources.filter((i) => !i.present);
  rec.check('no pinned source is missing', missing.length === 0, missing.slice(0, 12).map((i) => i.id).join(', ') + (missing.length > 12 ? ` and ${missing.length - 12} more` : '') + (missing.length ? ' (run make proofs-library)' : ''));
  // quick checks the size; standard and full re-hash every file (about a second a hundred megabytes)
  const deep = PROFILE !== 'quick';
  let bad = 0;
  let bytes = 0;
  for (const item of sources.filter((i) => i.present)) {
    const size = fs.statSync(item.file).size;
    bytes += size;
    if (size !== item.bytes) {
      bad += 1;
      rec.check('the size is the pinned size', false, `${size} vs ${item.bytes}`, item.id);
    } else if (deep && hash(item.file) !== item.sha256) {
      bad += 1;
      rec.check('the SHA-256 is the pinned one', false, undefined, item.id);
    }
  }
  rec.check(deep ? 'every present source has its pinned SHA-256' : 'every present source has its pinned size', bad === 0, `${bad} differ`);
  rec.metric('sources', sources.length);
  rec.metric('library size (MB)', bytes / 1e6);
});

customTest('L02', 'Every source names its origin, author and license (the attribution the library is shared under)', 'quick', 60_000, async (rec) => {
  const sources = items.filter((i) => !i.derived && i.sha256);
  const incomplete = sources.filter((i) => !i.license || !i.author);
  rec.check('each source carries a license name and an author', incomplete.length === 0, incomplete.slice(0, 10).map((i) => i.id).join(', '));
  const nonFree = sources.filter((i) => /\b(nc|nd)\b|all rights reserved|non-?free/i.test(`${i.license}`));
  rec.check('no source is under a license that forbids a use or a change', nonFree.length === 0, nonFree.map((i) => `${i.id}: ${i.license}`).join('; '));
  const byLicense = new Map<string, number>();
  for (const i of sources) byLicense.set(i.license ?? '?', (byLicense.get(i.license ?? '?') ?? 0) + 1);
  rec.table({ title: 'Sources by license', columns: ['License', 'Files'], rows: [...byLicense].sort((a, b) => b[1] - a[1]) });
});

customTest('L03', 'Every derived file is what its recipe promised', 'quick', 20 * 60_000, async (rec) => {
  const derived = lib.items.filter((i) => i.derived && i.present);
  rec.record.inputs = derived.length;
  const missing = items.filter((i) => i.derived && !i.present);
  rec.check('every planned derived file is built', missing.length === 0, missing.slice(0, 10).map((i) => i.id).join(', ') + (missing.length ? ' (run make proofs-library)' : ''));
  const rows: (string | number)[][] = [];
  const asserted = new Set<string>();
  for (const item of derived) {
    let info;
    try {
      info = await inspect(fs.readFileSync(item.file));
    } catch (error) {
      if (item.expect?.refused || item.expect?.observe) continue; // files made to be refused need not decode
      rec.check('the file decodes', false, error instanceof Error ? error.message.split('\n')[0] : String(error), item.id);
      continue;
    }
    const e = item.expect ?? {};
    if (e.orientation !== undefined) {
      asserted.add('orientation');
      const tagged = info.orientation ?? info.exif.orientation;
      rec.check(`carries EXIF orientation ${e.orientation}`, tagged === e.orientation, `${tagged}`, item.id);
    }
    if (e.hasGps) {
      asserted.add('gps');
      rec.check('carries a GPS position', info.exif.gps, undefined, item.id);
    }
    if (e.hasIcc) {
      asserted.add('icc');
      rec.check('carries an ICC profile', info.hasIcc, info.iccDescription, item.id);
    }
    if (item.id.startsWith('lossless-')) {
      asserted.add('plain RGB');
      rec.check('is an 8-bit RGB PNG of 768x512 or 512x768 with no profile and no alpha', info.format === 'png' && info.space === 'srgb' && info.depth === 'uchar' && info.channels === 3 && !info.hasIcc && ['768x512', '512x768'].includes(`${info.width}x${info.height}`), `${info.format} ${info.width}x${info.height} ${info.space} ${info.depth}, ${info.channels} channels, ICC ${info.hasIcc}`, item.id);
    }
    if (item.tags.includes('alpha')) {
      asserted.add('alpha');
      rec.check('has an alpha channel', info.hasAlpha, undefined, item.id);
    }
    if (item.id.startsWith('fmt-') && !e.refused) {
      asserted.add('format');
      const want = item.format === 'avif' ? 'heif' : item.format;
      rec.check(`is a ${item.format} file`, info.format === want, info.format, item.id);
    }
    if (item.tags.includes('color-mode')) {
      asserted.add('color mode');
      const spec = item.id.includes('cmyk') ? 'cmyk' : item.id.includes('gray16') ? 'grey16' : /rgb16|16bit/.test(item.id) ? 'rgb16' : 'b-w';
      rec.check(`is ${spec}`, info.space === spec || (spec === 'b-w' && ['b-w', 'grey16'].includes(info.space)), info.space, item.id);
    }
    if (rows.length < 14 && (e.hasGps || e.orientation !== undefined || item.tags.includes('color-mode'))) rows.push([item.id, info.format, `${info.width}x${info.height}`, info.space, info.depth, info.hasIcc ? (info.iccDescription ?? 'yes') : 'none', info.exif.make ?? '', info.exif.gps ? 'GPS' : '', info.orientation ?? '']);
  }
  rec.table({ title: 'A sample of derived files, as decoded', columns: ['Id', 'Format', 'Size', 'Space', 'Depth', 'ICC', 'Make', 'GPS', 'Orientation'], rows });
  rec.metric('properties asserted', [...asserted].join(', '));
});

customTest('L04', 'The library covers the formats, quality tiers and sources the proofs claim', 'quick', 60_000, async (rec) => {
  type Need = [what: string, min: number, pred: (i: LibItem) => boolean];
  const own: Need[] = [
    ['JPEG photographs', 20, (i) => i.format === 'jpeg'],
    ['PNG files', 10, (i) => i.format === 'png'],
    ['WebP files', 3, (i) => i.format === 'webp' && !i.expect?.refused],
    ['AVIF files', 3, (i) => i.format === 'avif'],
    ['TIFF files', 3, (i) => i.format === 'tiff'],
    ['files made to be refused', 8, (i) => Boolean(i.expect?.refused)],
    ['social-tier images', 12, (i) => i.tier === 'social' && !i.expect?.refused],
    ['consumer-tier images', 6, (i) => i.tier === 'consumer' && !i.expect?.refused],
    ['prosumer-tier images', 10, (i) => i.tier === 'prosumer' && !i.expect?.refused],
    ['professional-tier images', 12, (i) => i.tier === 'professional' && !i.expect?.refused],
  ];
  const added = (proofModule.coverage?.needs ?? []).map(({ what, min, pred }): Need => [what, min, pred]);
  const rows: (string | number)[][] = [];
  // The originals of the lossless pictures ("base") don't count: no scenario processes them
  const count = (from: LibItem[], needs: Need[]): void => {
    for (const [what, min, pred] of needs) {
      const n = from.filter((i) => i.present && !i.tags.includes('base') && pred(i)).length;
      rows.push([what, n, min, n >= min ? 'yes' : 'NO']);
      rec.check(`the library has at least ${min} ${what}`, n >= min, `${n}`);
    }
  };
  count(lib.items, own);
  count(items, added);
  rec.table({ title: 'Coverage', columns: ['What', 'In the library', 'Needed', 'Covered'], rows });
  proofModule.coverage?.tables(rec);
});
