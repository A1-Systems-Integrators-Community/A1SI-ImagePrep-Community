// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The same job on each quality tier. A social-media JPEG that has been shared three times, a phone photograph, an
 * enthusiast's lossless file and a professional 40 MP picture are not the same material: this runs one job (resize, light
 * tone, sharpen, WebP) over each tier's files and reports, tier by tier, what the files were, what came out and what it cost.
 */
import { fmt as f2 } from './lib/recorder';
import type { LibItem, Tier } from './lib/library';
import { customTest } from './lib/scenario';
import { inspect } from './lib/inspect';
import { loadRgb, noiseSigma, psnr, sharpness, ssim, toGray } from './lib/metrics';
import { oracleRgb } from './lib/pixels';
import { contactSheet } from './lib/metrics';
import { outputsDir } from './lib/env';
import { expectedDims } from './lib/oracle';

const TIERS: Tier[] = ['social', 'consumer', 'prosumer', 'professional'];
const mean = (v: number[]): number => {
  const x = v.filter(Number.isFinite);
  return x.length ? x.reduce((a, b) => a + b, 0) / x.length : NaN;
};

customTest('Q01', 'The same job on social, consumer, prosumer and professional files: what each tier was, what came out, and what it cost', 'quick', 40 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  const options = { target_width: 1280, target_height: 1280, resize_mode: 'fit_down', brightness: 4, contrast_adjust: 6, sharpen_amount: 70, sharpen_radius: 1.2, output_format: 'webp', quality: 82 };
  const rows: (string | number)[][] = [];
  const sheet: { label: string; before: Buffer; after: Buffer }[] = [];
  let total = 0;
  for (const tier of TIERS) {
    // The lossless photographs first in their tier (the other PNGs there are scans and drawings), and not their originals ("base")
    const items = lib
      .select({ tier })
      .filter((i: LibItem) => !i.expect?.refused && !i.expect?.damaged && !i.expect?.observe && (i.width ?? 0) * (i.height ?? 0) < 60e6 && !i.tags.includes('limit') && !i.tags.includes('edge') && !i.tags.includes('base'))
      .sort((a, b) => Number(b.id.startsWith('lossless-')) - Number(a.id.startsWith('lossless-')))
      .slice(0, 8);
    if (items.length < 2) {
      rec.note(`${tier}: only ${items.length} file(s) in the library, skipped`);
      continue;
    }
    const imports = await session.ensureImported(items);
    const accepted = items.filter((i) => imports.get(i.id)?.image);
    const batch = await api.createBatch(`Q01 ${tier}`);
    await api.addToBatch(batch, accepted.map((i) => imports.get(i.id)!.image!.id));
    const started = Date.now();
    const job = await api.waitJob((await api.startJob({ batch_id: batch, ...options })).id, { timeoutMs: 20 * 60_000 });
    const seconds = (Date.now() - started) / 1000;
    rec.check(`${tier}: the job completed`, job.status === 'completed', `${job.status} ${job.failed_images} failed`);
    const m = { mp: [] as number[], bppIn: [] as number[], bytesIn: [] as number[], bytesOut: [] as number[], psnr: [] as number[], ssim: [] as number[], sharpIn: [] as number[], sharpOut: [] as number[], noiseIn: [] as number[], noiseOut: [] as number[], scoreIn: [] as number[], scoreOut: [] as number[] };
    for (const item of accepted) {
      const image = imports.get(item.id)!.image!;
      const out = (await api.outputsOf(image.id, job.id))[0];
      if (!rec.check(`${tier}: has an output`, Boolean(out), undefined, item.id) || !out) continue;
      const file = await api.outputFile(image.id, out.id);
      const info = await inspect(file.bytes);
      const src = await inspect(await import('node:fs').then((fs) => fs.readFileSync(item.file)));
      const upright = (src.orientation ?? 1) >= 5 ? { width: src.height, height: src.width } : { width: src.width, height: src.height };
      const want = expectedDims(upright, options);
      rec.check(`${tier}: the size follows the rules`, !want || (info.width === want.width && info.height === want.height), `${info.width}x${info.height} vs ${want?.width}x${want?.height}`, item.id);
      const expected = await oracleRgb(await import('node:fs').then((fs) => fs.readFileSync(item.file)), (p) => p.resize(info.width, info.height, { fit: 'fill', kernel: 'lanczos3' }));
      const got = await loadRgb(file.bytes);
      m.mp.push((upright.width * upright.height) / 1e6);
      m.bytesIn.push(item.bytes);
      m.bppIn.push((item.bytes * 8) / (upright.width * upright.height));
      m.bytesOut.push(file.bytes.length);
      m.psnr.push(psnr(got, expected));
      m.ssim.push(ssim(got, expected));
      m.sharpIn.push(sharpness(toGray(expected)));
      m.sharpOut.push(sharpness(toGray(got)));
      m.noiseIn.push(noiseSigma(toGray(expected)));
      m.noiseOut.push(noiseSigma(toGray(got)));
      if (image.ai_detection_score != null) m.scoreIn.push(image.ai_detection_score);
      if (out.ai_detection_score != null) m.scoreOut.push(out.ai_detection_score);
      total += 1;
      if (sheet.length < 12 && m.mp.length === 1) sheet.push({ label: `${tier}: ${item.id}`, before: await import('node:fs').then((fs) => fs.readFileSync(item.file)), after: file.bytes });
    }
    rows.push([tier, accepted.length, f2(mean(m.mp), 1), f2(mean(m.bppIn), 2), f2(mean(m.bytesIn) / 1e6, 2), f2(mean(m.bytesOut) / 1e3, 0), f2(mean(m.psnr), 1), f2(mean(m.ssim), 3), f2(mean(m.noiseIn), 2), f2(mean(m.sharpOut) / Math.max(1, mean(m.sharpIn)), 2), f2(mean(m.scoreIn), 3), f2(mean(m.scoreOut), 3), f2(seconds / accepted.length, 2)]);
  }
  rec.record.inputs = total;
  rec.table({
    title: 'One job over each quality tier',
    columns: ['Tier', 'Files', 'Mean MP', 'Source bits per pixel', 'Source MB', 'Output KB', 'PSNR to source (dB)', 'SSIM', 'Source noise', 'Sharpness gain', 'AI score before', 'AI score after', 'Seconds per file'],
    rows,
    note: 'Bits per pixel is how hard the source was compressed: low for social-media files, high for lossless and professional ones. The job is the same for every tier: fit within 1280, brightness +4, contrast +6, sharpen, WebP at 82.',
  });
  rec.check('every tier that was run has a row', rows.length >= 3, `${rows.length} tiers`);
  if (sheet.length) {
    const file = `${outputsDir('sheets')}/Q01.jpg`;
    await contactSheet(sheet, file);
    rec.sheet(file);
  }
});
