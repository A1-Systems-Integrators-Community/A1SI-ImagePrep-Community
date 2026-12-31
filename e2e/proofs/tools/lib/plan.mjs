// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Which derived files the library has, worked out from what is pinned in sources.json. `library.mjs plan` writes the
// result to manifest/derived.json so the list is reviewed in git; `library.mjs derive` builds the files. The plan is
// deterministic: bases are taken in id order, one bucket after another.
const PHOTO_BUCKETS = ['landscape', 'urban', 'portrait', 'wildlife', 'flora', 'sky', 'transport', 'astro', 'statue'];

/** `count` photographs, taking one from each bucket in turn (so a plan covers every subject). */
export function photoBases(sources, count) {
  const byBucket = PHOTO_BUCKETS.map((bucket) => sources.filter((s) => s.bucket === bucket && s.format === 'jpeg' && s.sha256).sort((a, b) => a.id.localeCompare(b.id)));
  const out = [];
  for (let round = 0; out.length < count; round++) {
    let took = false;
    for (const list of byBucket) {
      if (list[round] && out.length < count) {
        out.push(list[round]);
        took = true;
      }
    }
    if (!took) break;
  }
  return out;
}

export function derivedPlan(sources) {
  const plan = [];
  const add = (entry) => plan.push(entry);
  const bases = photoBases(sources, 14);
  const named = (base, prefix) => `${prefix}-${base.id}`;

  // 0. Small lossless pictures (768x512 or 512x768, 8-bit RGB, no profile) from the federal photographs: stored without
  // loss and quick to process.
  sources
    .filter((s) => s.bucket === 'federal' && s.sha256)
    .sort((a, b) => a.id.localeCompare(b.id))
    .forEach((base) => {
      add({ id: named(base, 'lossless'), from: base.id, op: 'lossless', params: {}, tier: 'prosumer', format: 'png', ext: 'png', tags: ['photo', 'lossless', 'png'] });
    });

  // 1. Social media quality: what a photo looks like after a platform has had it.
  bases.slice(0, 12).forEach((base) => {
    for (const style of ['ig', 'wa', 'gen3']) {
      add({ id: named(base, `social-${style}`), from: base.id, op: 'social', params: { style }, tier: 'social', format: 'jpeg', ext: 'jpg', tags: ['photo', 'social', `social-${style}`] });
    }
  });
  bases.slice(0, 6).forEach((base) => {
    add({ id: named(base, 'social-fb'), from: base.id, op: 'social', params: { style: 'fb' }, tier: 'social', format: 'jpeg', ext: 'jpg', tags: ['photo', 'social', 'progressive'] });
    add({ id: named(base, 'social-thumb'), from: base.id, op: 'social', params: { style: 'thumb' }, tier: 'social', format: 'jpeg', ext: 'jpg', tags: ['photo', 'social', 'thumbnail'] });
    add({ id: named(base, 'social-webp'), from: base.id, op: 'social', params: { style: 'webp' }, tier: 'social', format: 'webp', ext: 'webp', tags: ['photo', 'social', 'webp'] });
  });

  // 2. Phone files: ICC profile, EXIF with a GPS position, and EXIF orientation.
  const phoneBases = bases.slice(0, 4);
  phoneBases.forEach((base, i) => {
    add({ id: named(base, 'phone-iphone-p3'), from: base.id, op: 'phone', params: { profile: 'iphone-p3' }, tier: 'consumer', format: 'jpeg', ext: 'jpg', tags: ['photo', 'phone', 'display-p3', 'exif', 'gps'], expect: { hasGps: true, hasIcc: true } });
    if (i < 2) add({ id: named(base, 'phone-pixel'), from: base.id, op: 'phone', params: { profile: 'pixel-srgb' }, tier: 'consumer', format: 'jpeg', ext: 'jpg', tags: ['photo', 'phone', 'exif', 'gps'], expect: { hasGps: true } });
  });
  if (bases[1]) {
    add({ id: named(bases[1], 'phone-portrait-o6'), from: bases[1].id, op: 'phone', params: { profile: 'portrait-o6' }, tier: 'consumer', format: 'jpeg', ext: 'jpg', tags: ['photo', 'phone', 'portrait', 'orientation', 'exif', 'gps'], expect: { orientation: 6, hasGps: true } });
  }
  if (bases[0]) {
    for (let orientation = 1; orientation <= 8; orientation++) {
      add({ id: `orient-${orientation}-${bases[0].id}`, from: bases[0].id, op: 'phone', params: { profile: 'orient', orientation }, tier: 'consumer', format: 'jpeg', ext: 'jpg', tags: ['photo', 'orientation', `orientation-${orientation}`], expect: { orientation } });
    }
  }

  // 3. The formats and color modes the app reads (and the ones it refuses), from three photographs.
  const formatBases = [bases[0], bases[2], bases[4]].filter(Boolean);
  const variants = [
    ['png-rgb', 'png', 'png'], ['png-rgba', 'png', 'png'], ['png-gray', 'png', 'png'], ['png-gray16', 'png', 'png'], ['png-rgb16', 'png', 'png'],
    ['png-palette', 'png', 'png'], ['png-interlaced', 'png', 'png'], ['webp-q50', 'webp', 'webp'], ['webp-lossless', 'webp', 'webp'], ['webp-alpha', 'webp', 'webp'],
    ['avif-q50', 'avif', 'avif'], ['avif-q80', 'avif', 'avif'], ['avif-lossless', 'avif', 'avif'], ['avif-alpha', 'avif', 'avif'],
    ['tiff-lzw', 'tiff', 'tif'], ['tiff-deflate', 'tiff', 'tif'], ['tiff-none-16bit', 'tiff', 'tif'], ['tiff-cmyk', 'tiff', 'tif'], ['tiff-gray', 'tiff', 'tif'],
    ['jpeg-progressive', 'jpeg', 'jpg'], ['jpeg-444-q98', 'jpeg', 'jpg'], ['jpeg-gray', 'jpeg', 'jpg'], ['jpeg-cmyk', 'jpeg', 'jpg'], ['jpeg-p3', 'jpeg', 'jpg'], ['jpeg-q10', 'jpeg', 'jpg'], ['jpeg-q30-444', 'jpeg', 'jpg'],
  ];
  variants.forEach(([variant, fmt, ext], i) => {
    // Each variant from one base (rotating), so the library stays small and every base meets several.
    const base = formatBases[i % formatBases.length];
    if (!base) return;
    const alpha = /alpha|rgba|palette/.test(variant);
    add({ id: `fmt-${variant}-${base.id}`, from: base.id, op: 'format', params: { variant }, tier: variant.includes('q10') ? 'social' : 'prosumer', format: fmt, ext, tags: ['format', variant, ...(alpha ? ['alpha'] : []), ...(/16|cmyk|gray/.test(variant) ? ['color-mode'] : [])] });
  });
  if (formatBases[0]) {
    add({ id: `refused-gif-${formatBases[0].id}`, from: formatBases[0].id, op: 'format', params: { variant: 'gif' }, tier: 'social', format: 'gif', ext: 'gif', tags: ['format', 'gif', 'unsupported'], expect: { refused: ['unsupported_type'] } });
    add({ id: `refused-bmp-${formatBases[0].id}`, from: formatBases[0].id, op: 'format', params: { variant: 'bmp' }, tier: 'consumer', format: 'bmp', ext: 'bmp', tags: ['format', 'bmp', 'unsupported'], expect: { refused: ['unsupported_type'] } });
  }

  // 4. Damaged copies with their clean reference, so a correction can be measured against the truth.
  bases.slice(0, 4).forEach((base, i) => {
    add({ id: `ref-${base.id}`, from: base.id, op: 'reference', params: {}, tier: 'prosumer', format: 'png', ext: 'png', tags: ['reference'] });
    const defects = [['noise', { sigma: 18 }], ['blur', { sigma: 2.2 }], ['dark', {}], ['bright', {}], ['faded', {}], ['hazy', {}], ['cast', {}], ['border', {}], ['negative', {}], ['vignette', {}]];
    defects.forEach(([kind, params]) => {
      // Four bases times ten defects is a lot of PNG: two bases take every defect, the others the first four.
      if (i >= 2 && !['noise', 'blur', 'dark', 'cast'].includes(kind)) return;
      add({ id: `defect-${kind}-${base.id}`, from: base.id, reference: `ref-${base.id}`, op: 'defect', params: { kind, ...params }, tier: 'prosumer', format: 'png', ext: 'png', tags: ['defect', kind] });
    });
  });
  add({ id: 'doc-page-clean', op: 'doc', params: { kind: 'clean' }, tier: 'prosumer', format: 'png', ext: 'png', tags: ['document', 'text', 'synthetic', 'reference'] });
  add({ id: 'doc-page-skew', reference: 'doc-page-clean', op: 'doc', params: { kind: 'skew', degrees: 2.5 }, tier: 'prosumer', format: 'png', ext: 'png', tags: ['document', 'text', 'synthetic', 'skew'], expect: { skewDegrees: 2.5 } });
  add({ id: 'doc-page-scan', reference: 'doc-page-clean', op: 'doc', params: { kind: 'scan' }, tier: 'social', format: 'jpeg', ext: 'jpg', tags: ['document', 'text', 'synthetic', 'scan'] });

  // 5. Edges and limits (synthetic: a pattern, not a photograph).
  add({ id: 'edge-wide-9000x120', op: 'edge', params: { size: [9000, 120], format: 'png' }, tier: 'prosumer', format: 'png', ext: 'png', tags: ['edge', 'aspect'] });
  add({ id: 'edge-tall-120x9000', op: 'edge', params: { size: [120, 9000], format: 'png' }, tier: 'prosumer', format: 'png', ext: 'png', tags: ['edge', 'aspect'] });
  add({ id: 'edge-tiny-16x16', op: 'edge', params: { size: [16, 16], format: 'png' }, tier: 'social', format: 'png', ext: 'png', tags: ['edge', 'tiny'] });
  add({ id: 'edge-max-7000x7000', op: 'edge', params: { size: [7000, 7000], format: 'png' }, tier: 'professional', format: 'png', ext: 'png', tags: ['edge', 'limit', 'large'], expect: { maxPixels: true } });
  add({ id: 'refused-over-pixels-7500x7500', op: 'edge', params: { size: [7500, 7500], format: 'png' }, tier: 'professional', format: 'png', ext: 'png', tags: ['edge', 'limit', 'refused'], expect: { refused: ['too_many_pixels'] } });
  add({ id: 'refused-over-side-10001x64', op: 'edge', params: { size: [10001, 64], format: 'png' }, tier: 'prosumer', format: 'png', ext: 'png', tags: ['edge', 'limit', 'refused'], expect: { refused: ['dimension_too_large'] } });

  // 6. Files that are not what they say (refused, or taken for what their bytes are; none may crash the app).
  const jpegBase = bases[0];
  const pngRef = plan.find((p) => p.op === 'reference');
  const negatives = [
    // [kind, base, extension, format, how the app must answer]
    ['zero-byte', null, 'jpg', 'jpeg', { refused: ['unsupported_type'] }, 'refused'],
    ['text-as-image', null, 'jpg', 'jpeg', { refused: ['unsupported_type'] }, 'refused'],
    ['png-as-jpg', pngRef?.id, 'jpg', 'png', { observe: true }, 'edge'],
    ['heic-stub', null, 'heic', 'heic', { refused: ['unsupported_type'] }, 'refused'],
    // Damaged inside a valid header: the import may accept them; the app must then fail the image cleanly.
    ['truncated-jpeg', jpegBase?.id, 'jpg', 'jpeg', { damaged: true }, 'damaged'],
    ['corrupt-png', pngRef?.id, 'png', 'png', { damaged: true }, 'damaged'],
  ];
  for (const [kind, from, ext, fmt, expect, prefix] of negatives) {
    if (from === undefined) continue;
    add({ id: `${prefix}-${kind}`, ...(from ? { from } : {}), op: 'negative', params: { kind }, tier: 'social', format: fmt, ext, tags: ['negative', kind], expect });
  }
  if (jpegBase) add({ id: 'edge-jpeg-plus-zip', from: jpegBase.id, op: 'negative', params: { kind: 'jpeg-plus-zip' }, tier: 'consumer', format: 'jpeg', ext: 'jpg', tags: ['negative', 'polyglot'], expect: { observe: true } });
  return plan;
}
