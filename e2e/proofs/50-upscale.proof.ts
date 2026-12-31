// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Upscaling (Real-ESRGAN on ONNX Runtime) measured against ground truth: a picture shrunk to a quarter, enlarged by the
 * app, and compared with the original it came from.
 */
import sharp from 'sharp';
import { loadRgb, loadRgbAt, psnr, sharpness, ssim, toGray } from './lib/metrics';
import { lossless, fmt } from './lib/pick';
import { pixelAt } from './lib/pixels';
import { fmt as f2 } from './lib/recorder';
import { customTest, scenarioTest } from './lib/scenario';


const mean = (v: number[]): number => {
  const x = v.filter(Number.isFinite);
  return x.length ? x.reduce((a, b) => a + b, 0) / x.length : NaN;
};

// -- upscaling against ground truth ------------------------------------------------------------------------------------

customTest('U01', 'Upscaling 2x, 3x and 4x by the app (Real-ESRGAN) against the original the small copy came from', undefined, 30 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  const originals = lossless(lib, 3);
  if (originals.length < 2) {
    rec.skip('too few lossless pictures');
    return;
  }
  const rows: (string | number)[][] = [];
  for (const scale of [2, 3, 4]) {
    const stats = { psnrApp: [] as number[], psnrBase: [] as number[], ssimApp: [] as number[], ssimBase: [] as number[], sharpApp: [] as number[], sharpBase: [] as number[], sharpTruth: [] as number[], ms: [] as number[] };
    for (const item of originals) {
      // The truth is a 384x256 piece of the original (the model runs on a CPU as well as a GPU, and takes minutes over a whole
      // picture); the small copy is that piece shrunk by `scale`, as a Lanczos resample of the lossless picture.
      const piece = await sharp(item.file).extract({ left: 128, top: 128, width: 384, height: 256 }).png().toBuffer();
      const lw = Math.floor(384 / scale);
      const lh = Math.floor(256 / scale);
      const small = await sharp(piece).resize(lw, lh, { kernel: 'lanczos3', fit: 'fill' }).png().toBuffer();
      const up = await api.importBytes(small, `${item.id}-small-x${scale}.png`);
      if (!rec.check('the small copy imports', Boolean(up.image), up.code, item.id)) continue;
      await api.settled(up.image!.id);
      const started = Date.now();
      const done = await api.waitJob((await api.startJob({ image_ids: [up.image!.id], upscale_scale: scale, output_format: 'png', quality: 100 })).id, { timeoutMs: 15 * 60_000 });
      stats.ms.push(Date.now() - started);
      rec.check(`x${scale}: the job completed`, done.status === 'completed', `${done.status} ${JSON.stringify(done.error_summary ?? []).slice(0, 160)}`, item.id);
      const out = (await api.outputsOf(up.image!.id, done.id))[0];
      if (!out) continue;
      rec.check(`x${scale}: the output is exactly ${scale} times the small copy`, out.width === lw * scale && out.height === lh * scale, `${out.width}x${out.height} from ${lw}x${lh}`, item.id);
      const file = await api.outputFile(up.image!.id, out.id);
      const history = JSON.stringify((await api.history(up.image!.id)).body);
      rec.check(`x${scale}: the model ran (no Lanczos fallback in the history)`, !/model_missing|model_failed|input_too_large/.test(history), history.match(/model_missing|model_failed|input_too_large/)?.[0], item.id);
      const truth = await loadRgbAt(piece, lw * scale, lh * scale);
      const app = await loadRgb(file.bytes);
      const baseline = await loadRgb(await sharp(small).resize(lw * scale, lh * scale, { kernel: 'lanczos3', fit: 'fill' }).png().toBuffer());
      if (app.width !== truth.width || app.height !== truth.height) continue;
      stats.psnrApp.push(psnr(app, truth));
      stats.psnrBase.push(psnr(baseline, truth));
      stats.ssimApp.push(ssim(app, truth));
      stats.ssimBase.push(ssim(baseline, truth));
      stats.sharpApp.push(sharpness(toGray(app)));
      stats.sharpBase.push(sharpness(toGray(baseline)));
      stats.sharpTruth.push(sharpness(toGray(truth)));
    }
    rows.push([`x${scale}`, f2(mean(stats.psnrApp), 2), f2(mean(stats.psnrBase), 2), f2(mean(stats.ssimApp), 4), f2(mean(stats.ssimBase), 4), f2(mean(stats.sharpApp), 0), f2(mean(stats.sharpBase), 0), f2(mean(stats.sharpTruth), 0), f2(mean(stats.ms) / 1000, 1)]);
    rec.check(`x${scale}: the app's enlargement is a faithful picture (SSIM to the original above 0.5)`, mean(stats.ssimApp) > 0.5, f2(mean(stats.ssimApp), 3));
    rec.check(`x${scale}: the app's enlargement has more detail than a plain Lanczos one (sharpness)`, mean(stats.sharpApp) > mean(stats.sharpBase), `${f2(mean(stats.sharpApp), 0)} vs ${f2(mean(stats.sharpBase), 0)}`);
  }
  rec.table({
    title: 'Upscaling against ground truth (mean of three 384x256 pieces of lossless pictures)',
    columns: ['Scale', 'PSNR app (dB)', 'PSNR Lanczos (dB)', 'SSIM app', 'SSIM Lanczos', 'Sharpness app', 'Sharpness Lanczos', 'Sharpness original', 'Seconds per image'],
    rows,
    note: 'A neural enlargement scores lower on PSNR than an interpolation and higher on sharpness: it invents plausible detail; PSNR rewards the average. Both are shown.',
  });
});

scenarioTest({
  id: 'U03',
  group: 'upscale',
  title: 'Transparency through the model: a cut-out shrunk to 300 px and upscaled 2x keeps its alpha',
  items: (lib) => fmt(lib, 'png-rgba').slice(0, 2),
  timeoutMs: 15 * 60_000,
  options: { target_width: 300, target_height: 300, resize_mode: 'fit', upscale_scale: 2, output_format: 'png', quality: 100 },
  similar: false,
  verify: async (r, rec, session) => {
    const history = JSON.stringify((await session.api.history(r.image.id)).body);
    rec.check('the model ran (no fallback recorded)', !/model_missing|model_failed|input_too_large/.test(history), history.match(/model_missing|model_failed|input_too_large/)?.[0], r.item.id);
    rec.check('the PNG has an alpha channel', r.out!.hasAlpha, undefined, r.item.id);
    const [corner, center] = await pixelAt(r.bytes!, [[1, 1], [Math.floor(r.out!.width / 2), Math.floor(r.out!.height / 2)]]);
    rec.check('the transparent corner stays transparent', corner![3]! <= 40, `alpha ${corner![3]}`, r.item.id);
    rec.check('the opaque center stays opaque', center![3]! >= 200, `alpha ${center![3]}`, r.item.id);
  },
});

scenarioTest({
  id: 'U02',
  group: 'upscale',
  title: 'An input over 2 MP falls back to Lanczos and says so, and keeps its transparency',
  // Over 2 MP, so the model is not used: the pictures at 2048 px on the long edge that are not panoramas.
  items: (lib) => [...lib.select({ idPrefix: 'social-fb-', minMP: 2.2, limit: 2 }), ...fmt(lib, 'png-rgba').filter((i) => (i.width ?? 0) * (i.height ?? 0) > 2.2e6).slice(0, 1)],
  minItems: 2,
  timeoutMs: 10 * 60_000,
  options: { upscale_scale: 2, output_format: 'png', quality: 100 },
  similar: false,
  verify: async (r, rec, session) => {
    const history = JSON.stringify((await session.api.history(r.image.id)).body);
    const big = (r.item.width ?? 0) * (r.item.height ?? 0) > 2e6;
    if (big) rec.check('the history records the Lanczos fallback and why (input_too_large)', /input_too_large/.test(history) && /lanczos/i.test(history), history.slice(0, 160), r.item.id);
    if (r.item.tags.includes('alpha')) {
      rec.check('the PNG still has an alpha channel after the upscale', r.out!.hasAlpha, undefined, r.item.id);
      const [corner] = await pixelAt(r.bytes!, [[1, 1]]);
      rec.check('the transparent corner is still transparent', corner![3]! <= 40, `alpha ${corner![3]}`, r.item.id);
    }
  },
});
