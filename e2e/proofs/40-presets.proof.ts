// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Presets: the system option sets, all 71 platform size presets (every one must produce exactly its published size), a
 * preset a person makes (it must give the same pixels as the same options sent inline), and the batch download bundles.
 */
import { test } from '@playwright/test';
import { createHash } from 'node:crypto';
import type { Json } from './lib/api';
import { inspect } from './lib/inspect';
import { lossless, photos, social } from './lib/pick';
import { closeTo } from './lib/pixels';
import { fmt as f2 } from './lib/recorder';
import { customTest, scenarioTest, uprightSize, type ItemResult, type JobScenario, type Variant } from './lib/scenario';
import { crc32, extract, readZip } from './lib/zip';
import { loadRgb } from './lib/metrics';

const scenarios: JobScenario[] = [
  {
    id: 'P01',
    group: 'presets',
    title: 'The system presets (web JPEG and WebP, lossless PNG) on small photographs',
    needs: 'quick',
    items: (lib) => [...photos(lib, 2, { maxMP: 4 }), ...lossless(lib, 2), ...social(lib, 2, 'ig')],
    timeoutMs: 20 * 60_000,
    similar: 18,
    variants: [
      { label: 'Web Optimized (JPEG)', presetName: 'Web Optimized (JPEG)', format: 'jpeg' },
      { label: 'Web Optimized (WebP)', presetName: 'Web Optimized (WebP)', format: 'webp' },
      { label: 'PNG Lossless', presetName: 'PNG Lossless', format: 'png' },
    ],
    aggregate: (runs, rec) => {
      rec.table({ title: 'System presets: output and AI-detection score', columns: ['Preset', 'Format', 'Mean size (KB)', 'Mean AI score of the output'], rows: runs.map((run) => [run.label, run.variant.format ?? '', f2(run.results.reduce((a, r) => a + (r.m.bytesOut ?? 0), 0) / Math.max(1, run.results.length) / 1000, 0), f2(run.results.reduce((a, r) => a + (r.output?.ai_detection_score ?? NaN), 0) / Math.max(1, run.results.length), 3)]) });
    },
  },
  {
    id: 'P02',
    group: 'presets',
    title: 'All platform size presets (profile photos, banners, posts, app icons, splash screens, covers, web breakpoints): each yields exactly its published size',
    needs: 'quick',
    items: (lib) => [...photos(lib, 2, { maxMP: 25 }), ...lib.select({ bucket: 'portrait', maxMP: 25, limit: 1 })].slice(0, 3),
    // 71 jobs in turn, one per preset: about 3 minutes on an idle laptop, over 9 on one that shares its CPU with another project's
    // builds (a run of 2026-12-19 timed out there). The cap is only against a hang; a function-valued `variants` is not multiplied.
    timeoutMs: 40 * 60_000,
    variants: async (session) => {
      const presets = (await session.api.platformPresets()) as unknown as { name: string; width: number; height: number | null; resize_mode: string; output_format: string; circle_crop: boolean; max_file_bytes: number | null; category: string; platform: string }[];
      return presets.map((p): Variant => ({
        label: `${p.platform}: ${p.name}`,
        platformPreset: p.name,
        format: p.output_format,
        // The size: exact for a fixed-size entry; a width-only breakpoint never enlarges and keeps the aspect ratio.
        dims: async (r: ItemResult) => {
          if (p.height === null) {
            const up = (await uprightSize(r))!;
            const w = Math.min(up.width, p.width);
            return { width: w, height: Math.round((up.height * w) / up.width), tol: 1 };
          }
          return { width: p.width, height: p.height };
        },
        verify: (r, rec) => {
          if (p.max_file_bytes) rec.check(`within the platform's file-size cap (${f2(p.max_file_bytes / 1048576, 1)} MiB)`, r.out!.bytes <= p.max_file_bytes, `${f2(r.out!.bytes / 1048576, 2)} MiB`, r.item.id);
          if (p.circle_crop) rec.check('a circle crop has transparent corners', r.out!.hasAlpha, undefined, r.item.id);
        },
        similar: false,
      }));
    },
    aggregate: (runs, rec) => {
      rec.table({ title: 'Platform presets', columns: ['Preset', 'Expected', 'Got (first file)', 'Format'], rows: runs.map((run) => [run.label, run.results[0]?.output ? `${run.variant.platformPreset}` : '', run.results[0]?.output ? `${run.results[0].output.width}x${run.results[0].output.height}` : 'none', run.results[0]?.output?.format ?? '']) });
      rec.metric('presets', runs.length);
    },
  },
];

for (const s of scenarios) scenarioTest(s);

customTest('P03', 'A preset a person makes gives the same pixels as the same options sent with the job', undefined, 10 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  const items = [...lossless(lib, 2), ...photos(lib, 2, { maxMP: 8 })];
  if (items.length < 2) {
    rec.skip('too few library items');
    return;
  }
  const imports = await session.ensureImported(items);
  const ids = items.map((i) => imports.get(i.id)!.image!.id);
  const options: Json = { target_width: 900, target_height: 900, resize_mode: 'fit', output_format: 'png', quality: 100, sharpen_amount: 80, sharpen_radius: 1.2, saturation_adjust: 15, border_width: 8, border_color: '#222222' };
  const made = await api.call<{ id: string; name: string; is_system?: boolean }>('/api/v1/presets/', { method: 'POST', json: { name: 'Proof preset', ...options } });
  rec.check('the preset was created (201)', made.status === 201, `${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
  if (made.status !== 201) return;
  rec.check('it is the person\'s own preset, not a system one', !made.body.is_system);
  const listed = (await api.presets('all')).some((p) => p.id === made.body.id);
  rec.check('it appears in the preset list', listed);
  const viaPreset = await api.createJob({ image_ids: ids, preset_id: made.body.id });
  const inline = await api.createJob({ image_ids: ids, ...options });
  rec.check('both jobs were accepted', viaPreset.status === 201 && inline.status === 201, `${viaPreset.status}/${inline.status}`);
  const [a, b] = await Promise.all([api.waitJob(viaPreset.body.id), api.waitJob(inline.body.id)]);
  rec.check('both finished completed', a.status === 'completed' && b.status === 'completed', `${a.status}/${b.status}`);
  let identical = 0;
  for (const id of ids) {
    const oa = (await api.outputsOf(id, a.id))[0];
    const ob = (await api.outputsOf(id, b.id))[0];
    if (!oa || !ob) {
      rec.check('each job made an output', false, id);
      continue;
    }
    const [fa, fb] = [await api.outputFile(id, oa.id), await api.outputFile(id, ob.id)];
    const same = createHash('sha256').update(fa.bytes).digest('hex') === createHash('sha256').update(fb.bytes).digest('hex');
    if (same) identical += 1;
    rec.check('the two outputs are the same pixels (SSIM 1)', same || (await closeTo(fa.bytes, await loadRgb(fb.bytes))).ssim === 1, `${oa.width}x${oa.height}`, id);
  }
  rec.metric('byte-identical outputs', `${identical} of ${ids.length}`);
  // A job freezes its options: changing the preset afterward must not change the finished job's snapshot.
  const patched = await api.call(`/api/v1/presets/${made.body.id}/`, { method: 'PATCH', json: { quality: 50, target_width: 100 } });
  const after = await api.job(a.id);
  rec.check('changing the preset afterward leaves the finished job\'s frozen options alone', patched.status === 200 && (after.body.options_snapshot as Json).target_width === 900, `${patched.status} width ${(after.body.options_snapshot as Json).target_width}`);
  const removed = await api.call(`/api/v1/presets/${made.body.id}/`, { method: 'DELETE' });
  rec.check('the preset deletes (204)', removed.status === 204, `${removed.status}`);
});

customTest('P04', 'Downloads: a batch or job ZIP is well formed, names are unique, and every file in it is a real image', 'quick', 10 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  const items = [...lossless(lib, 3), ...photos(lib, 3, { maxMP: 25 })];
  if (items.length < 3) {
    rec.skip('too few library items');
    return;
  }
  // Fresh imports (duplicates of the library files): a batch's ZIP holds every output of every image in it, and the
  // images the other scenarios used already have outputs from their jobs.
  const imports = await session.ensureImported(items, { force: true });
  const ids = items.map((i) => imports.get(i.id)!.image!.id);
  const batch = await api.createBatch('P04 downloads');
  await api.addToBatch(batch, ids);
  const jobs = [];
  for (const options of [{ target_width: 800, target_height: 800, output_format: 'webp', quality: 80 }, { target_width: 400, target_height: 400, resize_mode: 'fill', output_format: 'jpeg', quality: 85 }]) {
    const j = await api.createJob({ batch_id: batch, ...options });
    jobs.push(await api.waitJob(j.body.id));
  }
  rec.check('both jobs finished', jobs.every((j) => j.status === 'completed'));
  const zips = [
    // The original of each image, then each job's output under it.
    ['the batch ZIP', await api.batchZip(batch), ids.length * 3],
    ['the first job\'s ZIP', await api.jobZip(jobs[0]!.id), ids.length],
  ] as const;
  for (const [what, zip, wantEntries] of zips) {
    rec.check(`${what} downloads (200, application/zip)`, zip.status === 200 && /zip/.test(zip.type), `${zip.status} ${zip.type}`);
    let entries;
    try {
      entries = readZip(zip.bytes);
    } catch (error) {
      rec.check(`${what} is a readable ZIP`, false, error instanceof Error ? error.message : String(error));
      continue;
    }
    rec.check(`${what} holds ${wantEntries} files`, entries.length === wantEntries, `${entries.length}`);
    rec.check(`${what}: names are unique`, new Set(entries.map((e) => e.name.toLowerCase())).size === entries.length);
    rec.check(`${what}: names are plain file names (no path, no control characters)`, entries.every((e) => !/[\\/\u0000-\u001f]/.test(e.name.replace(/\/$/, '').split('/').pop() ?? '') && !e.name.includes('..')), entries.slice(0, 3).map((e) => e.name).join(', '));
    let bad = 0;
    for (const entry of entries) {
      const bytes = extract(zip.bytes, entry);
      const ok = bytes.length === entry.size && crc32(bytes) === entry.crc;
      if (!ok) bad += 1;
      try {
        const info = await inspect(bytes);
        if (info.width < 10) bad += 1;
      } catch {
        bad += 1;
      }
    }
    rec.check(`${what}: every entry has the size and CRC-32 it declares and decodes as an image`, bad === 0, `${bad} bad of ${entries.length}`);
    rec.table({ title: `${what}: entries`, columns: ['Name', 'Bytes', 'Method'], rows: entries.slice(0, 10).map((e) => [e.name, e.size, e.method === 8 ? 'deflate' : e.method === 0 ? 'stored' : String(e.method)]) });
  }
  // Per-image downloads: the original, and the variants list.
  const original = await api.originalFile(ids[0]!);
  rec.check('an original downloads under its own file name', original.status === 200 && original.disposition.includes(items[0]!.file.split(/[\\/]/).pop()!.split('.')[0]!), original.disposition);
  rec.check('the original is byte for byte the library file', original.status === 200 && createHash('sha256').update(original.bytes).digest('hex') === items[0]!.sha256, `${original.status}`);
  const variants = await api.call(`/api/v1/images/${ids[0]}/download-variants/`);
  rec.check('the variants list answers (200)', variants.status === 200, `${variants.status}`);
});

