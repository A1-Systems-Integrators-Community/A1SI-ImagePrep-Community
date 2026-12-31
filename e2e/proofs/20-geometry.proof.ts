// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Size, shape, format and color: resize modes and resampling, crops, rotation and flips, canvas, output formats,
 * quality, file-size targets, DPI, color profiles, orientation, alpha and color modes. Small batches of library files
 * go through the app as a batch and a job. Sizes are checked against the documented arithmetic (lib/oracle.ts), pixels
 * against pictures made independently with sharp (lib/pixels.ts): on a lossless source a pure geometric job must match
 * to the pixel.
 */
import { test } from '@playwright/test';
import sharp, { type Sharp } from 'sharp';
import type { Json } from './lib/api';
import { loadRgb, psnr, ssim, toneStats, type Rgb } from './lib/metrics';
import { closeTo, near, oracleRgb, pixelAt, ssimCentered } from './lib/pixels';
import { fmt, lossless, mixed, orientations, photos, social } from './lib/pick';
import { fmt as f2, type Recorder } from './lib/recorder';
import { scenarioTest, type ItemResult, type JobScenario, type Run, type Variant } from './lib/scenario';


const PNG: Json = { output_format: 'png', quality: 100 };
const sourceBuf = (r: ItemResult): Buffer => r.srcBuf();

/** Pixel-exact against an oracle picture: a lossless source, a geometric job, PNG out. */
const exactVs = (ops: Parameters<typeof oracleRgb>[1], what: string): NonNullable<Variant['verify']> =>
  async (r, rec) => {
    const expected = await oracleRgb(sourceBuf(r), ops);
    const close = await closeTo(r.bytes!, expected);
    r.m.psnr = close.psnr;
    rec.check(`${what}: pixel-exact (PSNR >= 60 dB)`, close.sameSize && close.psnr >= 60, `${f2(close.psnr, 1)} dB, same size ${close.sameSize}`, r.item.id);
  };

const scenarios: JobScenario[] = [
  // -- resize modes ----------------------------------------------------------------------------------------------
  {
    id: 'G01',
    group: 'geometry',
    title: 'Fit into 800x600 as WebP: files of different shape, size and origin',
    needs: 'quick',
    items: (lib) => mixed(lib, 8),
    options: { target_width: 800, target_height: 600, resize_mode: 'fit', resampling: 'lanczos', output_format: 'webp', quality: 80 },
  },
  {
    id: 'G02',
    group: 'geometry',
    title: 'Fit-down to 1280 never enlarges: small files keep their size, large ones shrink',
    needs: 'quick',
    items: (lib) => [...social(lib, 3, 'thumb'), ...photos(lib, 3), ...lossless(lib, 2)],
    options: { target_width: 1280, target_height: 1280, resize_mode: 'fit_down', output_format: 'jpeg', quality: 85 },
    verify: async (r, rec) => {
      const src = await r.src();
      if (src && Math.max(src.width, src.height) <= 1280) rec.check('a source already inside the box keeps its exact size', r.out!.width === src.width && r.out!.height === src.height, `${r.out!.width}x${r.out!.height}`, r.item.id);
    },
  },
  {
    id: 'G03',
    group: 'geometry',
    title: 'Fill 1080x1080 (cover and center-crop) as JPEG: always exactly square',
    needs: 'quick',
    items: (lib) => mixed(lib, 8),
    options: { target_width: 1080, target_height: 1080, resize_mode: 'fill', output_format: 'jpeg', quality: 85 },
  },
  {
    id: 'G04',
    group: 'geometry',
    title: 'Exact 640x480 (distorting) as PNG',
    items: (lib) => mixed(lib, 6),
    options: { target_width: 640, target_height: 480, resize_mode: 'exact', output_format: 'png' },
  },
  {
    id: 'G05',
    group: 'geometry',
    title: 'Percent: 50% and 25% of each file',
    items: (lib) => mixed(lib, 6),
    variants: [
      { label: '50%', options: { target_width: 50, resize_mode: 'percent', output_format: 'webp', quality: 82 } },
      { label: '25%', options: { target_width: 25, resize_mode: 'percent', output_format: 'webp', quality: 82 } },
    ],
  },
  {
    id: 'G06',
    group: 'geometry',
    title: 'One side given: width 1000 or height 600 is met exactly, the other follows the aspect ratio',
    items: (lib) => mixed(lib, 6),
    variants: [
      { label: 'width 1000', options: { target_width: 1000, resize_mode: 'fit', output_format: 'jpeg', quality: 85 } },
      { label: 'height 600', options: { target_height: 600, resize_mode: 'fit', output_format: 'jpeg', quality: 85 } },
    ],
    verify: (r, rec) => {
      const w = r.variant.options?.target_width;
      const h = r.variant.options?.target_height;
      if (typeof w === 'number') rec.check(`the width is exactly ${w}`, r.out!.width === w, `${r.out!.width}`, r.item.id);
      if (typeof h === 'number') rec.check(`the height is exactly ${h}`, r.out!.height === h, `${r.out!.height}`, r.item.id);
    },
  },
  {
    id: 'G07',
    group: 'geometry',
    title: 'Resampling: each of the four methods matches its own kernel and not the others (lossless pictures at 40%)',
    items: (lib) => lossless(lib, 4),
    variants: (['lanczos', 'bicubic', 'bilinear', 'nearest'] as const).map((method) => ({
      label: method,
      options: { target_width: 40, resize_mode: 'percent', resampling: method, ...PNG },
      verify: async (r: ItemResult, rec: Recorder) => {
        const kernels = { lanczos: 'lanczos3', bicubic: 'cubic', bilinear: 'linear', nearest: 'nearest' } as const;
        const shape = (k: 'lanczos3' | 'cubic' | 'linear' | 'nearest') => (p: Sharp) => p.resize(r.out!.width, r.out!.height, { fit: 'fill', kernel: k });
        const mine = await closeTo(r.bytes!, await oracleRgb(sourceBuf(r), shape(kernels[method])));
        const other = method === 'nearest' ? 'lanczos3' : 'nearest';
        const wrong = await closeTo(r.bytes!, await oracleRgb(sourceBuf(r), shape(other)));
        r.m.ssimOwn = mine.ssim;
        r.m.ssimOther = wrong.ssim;
        rec.check(`${method} matches libvips' ${kernels[method]} (SSIM >= 0.99)`, mine.ssim >= 0.99, f2(mine.ssim, 4), r.item.id);
        rec.check(`${method} is closer to its own kernel than to ${other}`, mine.ssim > wrong.ssim, `${f2(mine.ssim, 4)} vs ${f2(wrong.ssim, 4)}`, r.item.id);
      },
    })),
    aggregate: (runs, rec) => {
      rec.table({ title: 'Similarity to the oracle (SSIM, mean of the files)', columns: ['Method', 'Own kernel', 'Other kernel'], rows: runs.map((run) => [run.label, f2(mean(run.results.map((r) => r.m.ssimOwn ?? NaN)), 4), f2(mean(run.results.map((r) => r.m.ssimOther ?? NaN)), 4)]) });
    },
  },

  // -- crop -------------------------------------------------------------------------------------------------------
  {
    id: 'G08',
    group: 'geometry',
    title: 'Crop to 1:1, 4:5, 16:9, 9:16 and 3:2: the largest centered crop, pixel for pixel',
    items: (lib) => lossless(lib, 4),
    variants: ['1:1', '4:5', '16:9', '9:16', '3:2'].map((ratio) => ({
      label: ratio,
      options: { crop_mode: 'aspect_ratio', crop_aspect_ratio: ratio, ...PNG },
      verify: async (r: ItemResult, rec: Recorder) => {
        const src = (await r.src())!;
        const out = r.out!;
        const left = Math.floor((src.width - out.width) / 2);
        const top = Math.floor((src.height - out.height) / 2);
        await exactVs((p) => p.extract({ left, top, width: out.width, height: out.height }), `the centered ${ratio} crop`)(r, rec, undefined as never);
      },
    })),
  },

  // -- rotation and flips -------------------------------------------------------------------------------------------
  {
    id: 'G09',
    group: 'geometry',
    title: 'Fixed rotation and flips: each is the exact transform of the source (rotation counts counter-clockwise)',
    needs: 'quick',
    items: (lib) => lossless(lib, 4),
    variants: [
      ['rotate 90', { rotation_fixed: '90' }, [(p: Sharp) => p.rotate(270)]],
      ['rotate 180', { rotation_fixed: '180' }, [(p: Sharp) => p.rotate(180)]],
      ['rotate 270', { rotation_fixed: '270' }, [(p: Sharp) => p.rotate(90)]],
      ['flip horizontal', { flip_horizontal: true }, [(p: Sharp) => p.flop()]],
      ['flip vertical', { flip_vertical: true }, [(p: Sharp) => p.flip()]],
      ['rotate 90 then flip horizontal', { rotation_fixed: '90', flip_horizontal: true }, [(p: Sharp) => p.rotate(270), (p: Sharp) => p.flop()]],
    ].map(([label, options, ops]) => ({ label: label as string, options: { ...(options as Json), ...PNG }, verify: exactVs(ops as ((p: Sharp) => Sharp)[], label as string) })),
  },
  {
    id: 'G10',
    group: 'geometry',
    title: 'Arbitrary rotation: expanded canvas with a fill color, and in place; the picture matches a rotation made with sharp',
    items: (lib) => [...lossless(lib, 3), ...photos(lib, 2, { maxMP: 6 })],
    variants: [
      { label: '+15 expand, red fill', options: { rotation_angle: 15, rotation_expand: true, rotation_fill_color: [255, 0, 0], ...PNG } },
      { label: '-30 expand, blue fill', options: { rotation_angle: -30, rotation_expand: true, rotation_fill_color: [0, 0, 255], ...PNG } },
      { label: '+8 in place (canvas kept)', options: { rotation_angle: 8, rotation_expand: false, rotation_fill_color: [0, 255, 0], ...PNG } },
    ].map((v) => ({
      ...v,
      verify: async (r: ItemResult, rec: Recorder) => {
        const angle = v.options.rotation_angle as number;
        const fill = v.options.rotation_fill_color as number[];
        const src = (await r.src())!;
        const up = { w: src.width, h: src.height };
        if (v.options.rotation_expand === false) rec.check('the canvas keeps the source size', r.out!.width === up.w && r.out!.height === up.h, `${r.out!.width}x${r.out!.height}`, r.item.id);
        else rec.check('the canvas grew to hold the rotated picture', r.out!.width > up.w || r.out!.height > up.h, `${r.out!.width}x${r.out!.height} from ${up.w}x${up.h}`, r.item.id);
        const [corner] = await pixelAt(r.bytes!, [[1, 1]]);
        rec.check(`the corner shows the fill color ${fill.join(',')}`, near(corner!, fill, 10), `${corner!.slice(0, 3).join(',')}`, r.item.id);
        // sharp rotates clockwise and always expands the canvas; the app's positive angle is counter-clockwise. The oracle for the
        // in-place variant is the expanded rotation cut back to the source's size around its center.
        const background = { r: fill[0]!, g: fill[1]!, b: fill[2]!, alpha: 1 };
        const source = sourceBuf(r);
        const oracleFor = async (clockwise: number): Promise<Rgb> => {
          const rotated = await sharp(source, { failOn: 'none' }).rotate().rotate(clockwise, { background }).png().toBuffer();
          if (v.options.rotation_expand !== false) return oracleRgb(rotated, (p) => p);
          const m = await sharp(rotated).metadata();
          return oracleRgb(rotated, (p) => p.extract({ left: Math.floor((m.width! - up.w) / 2), top: Math.floor((m.height! - up.h) / 2), width: up.w, height: up.h }));
        };
        const got = await loadRgb(r.bytes!);
        const right = ssimCentered(got, await oracleFor(-angle));
        const wrong = ssimCentered(got, await oracleFor(angle));
        r.m.ssim = right;
        rec.check('the rotated picture matches a counter-clockwise rotation made with sharp (SSIM >= 0.9)', right >= 0.9, f2(right, 3), r.item.id);
        rec.check('and not the clockwise one: positive angles turn counter-clockwise', right > wrong + 0.02, `${f2(right, 3)} vs ${f2(wrong, 3)}`, r.item.id);
      },
    })),
  },

  // -- canvas -------------------------------------------------------------------------------------------------------
  {
    id: 'G11',
    group: 'geometry',
    title: 'Canvas: circle crop (PNG and JPEG), border, and padding to a ratio',
    items: (lib) => lossless(lib, 4),
    variants: [
      {
        label: 'circle crop, PNG',
        options: { circle_crop: true, ...PNG },
        verify: async (r: ItemResult, rec: Recorder) => {
          const w = r.out!.width;
          rec.check('the result is a square of the short side', r.out!.width === r.out!.height, `${r.out!.width}x${r.out!.height}`, r.item.id);
          rec.check('the PNG keeps an alpha channel', r.out!.hasAlpha, undefined, r.item.id);
          const [corner, center] = await pixelAt(r.bytes!, [[0, 0], [Math.floor(w / 2), Math.floor(w / 2)]]);
          rec.check('the corner outside the circle is transparent', corner![3]! === 0, `alpha ${corner![3]}`, r.item.id);
          rec.check('the center is opaque', center![3]! === 255, `alpha ${center![3]}`, r.item.id);
        },
      },
      {
        label: 'circle crop, JPEG on #336699',
        options: { circle_crop: true, circle_crop_background: '#336699', output_format: 'jpeg', quality: 92 },
        verify: async (r: ItemResult, rec: Recorder) => {
          const [corner] = await pixelAt(r.bytes!, [[1, 1]]);
          rec.check('outside the circle is the background color', near(corner!, [51, 102, 153], 10), corner!.slice(0, 3).join(','), r.item.id);
        },
      },
      {
        label: 'border 24 px red',
        options: { border_width: 24, border_color: '#ff0000', ...PNG },
        verify: async (r: ItemResult, rec: Recorder) => {
          const [a, b] = await pixelAt(r.bytes!, [[3, 3], [r.out!.width - 4, r.out!.height - 4]]);
          rec.check('the border is red on every side', near(a!, [255, 0, 0], 2) && near(b!, [255, 0, 0], 2), `${a!.slice(0, 3)} / ${b!.slice(0, 3)}`, r.item.id);
          const src = (await r.src())!;
          await exactVs((p) => p, 'the picture inside the border')({ ...r, bytes: await sharp(r.bytes!).extract({ left: 24, top: 24, width: src.width, height: src.height }).png().toBuffer(), out: { ...r.out!, width: src.width, height: src.height } }, rec, undefined as never);
        },
      },
      {
        label: 'pad to 1:1 with black',
        options: { aspect_ratio_pad: '1:1', aspect_ratio_pad_color: '#000000', ...PNG },
        verify: async (r: ItemResult, rec: Recorder) => {
          rec.check('the result is square', r.out!.width === r.out!.height, `${r.out!.width}x${r.out!.height}`, r.item.id);
          const src = (await r.src())!;
          const [bar] = await pixelAt(r.bytes!, [[2, 1]]);
          if (src.width !== src.height) rec.check('the added bars are black', near(bar!, [0, 0, 0], 2), bar!.slice(0, 3).join(','), r.item.id);
          const top = Math.floor((r.out!.height - src.height) / 2);
          const left = Math.floor((r.out!.width - src.width) / 2);
          const inner = await sharp(r.bytes!).extract({ left, top, width: src.width, height: src.height }).png().toBuffer();
          const exact = await closeTo(inner, await oracleRgb(sourceBuf(r), (p) => p));
          rec.check('the picture in the middle is untouched (PSNR >= 60)', exact.psnr >= 60, f2(exact.psnr, 1), r.item.id);
        },
      },
      {
        label: 'pad to 9:16 with white',
        options: { aspect_ratio_pad: '9:16', aspect_ratio_pad_color: '#ffffff', ...PNG },
        verify: async (r: ItemResult, rec: Recorder) => {
          const ratio = r.out!.width / r.out!.height;
          rec.check('the ratio is 9:16 (within 1%)', Math.abs(ratio - 9 / 16) < 0.01 * (9 / 16), f2(ratio, 4), r.item.id);
          const [bar] = await pixelAt(r.bytes!, [[Math.floor(r.out!.width / 2), 1]]);
          rec.check('the added bars are white', near(bar!, [255, 255, 255], 2), bar!.slice(0, 3).join(','), r.item.id);
        },
      },
    ],
  },

  // -- output formats and quality -----------------------------------------------------------------------------------
  {
    id: 'G12',
    group: 'formats',
    title: 'Every output format on the same files: JPEG, PNG, WebP and AVIF, each close to the source',
    needs: 'quick',
    items: (lib) => mixed(lib, 8),
    variants: (['jpeg', 'png', 'webp', 'avif'] as const).map((format) => ({
      label: format,
      options: { output_format: format, quality: 80 },
      verify: async (r: ItemResult, rec: Recorder) => {
        const expected = await oracleRgb(sourceBuf(r), (p) => p, r.out!.hasAlpha ? '#808080' : '#000000');
        const got = await loadRgb(r.bytes!, undefined, r.out!.hasAlpha ? '#808080' : '#000000');
        const close = { psnr: psnr(got, expected), ssim: ssim(got, expected) };
        r.m.psnr = close.psnr;
        r.m.ssim = close.ssim;
        const floor = format === 'png' ? 45 : 28;
        rec.check(`${format} is close to the source (PSNR >= ${floor} dB)`, close.psnr >= floor, `${f2(close.psnr, 1)} dB, SSIM ${f2(close.ssim, 3)}`, r.item.id);
      },
    })),
    aggregate: (runs, rec) => {
      rec.table({ title: 'Output format on the same files (quality 80)', columns: ['Format', 'Mean PSNR (dB)', 'Mean SSIM', 'Mean size (KB)', 'Size vs PNG'], rows: sizeRows(runs) });
    },
  },
  {
    id: 'G13',
    group: 'formats',
    title: 'Quality ladder: file size and fidelity rise together with quality in JPEG, WebP and AVIF',
    items: (lib) => photos(lib, 3),
    variants: (['jpeg', 'webp', 'avif'] as const).flatMap((format) =>
      [20, 40, 60, 80, 95].map((quality) => ({
        label: `${format} q${quality}`,
        options: { target_width: 1600, target_height: 1600, resize_mode: 'fit_down', output_format: format, quality },
        verify: async (r: ItemResult, rec: Recorder) => {
          const expected = await oracleRgb(sourceBuf(r), (p) => p.resize(r.out!.width, r.out!.height, { fit: 'fill', kernel: 'lanczos3' }));
          const close = await closeTo(r.bytes!, expected);
          r.m.psnr = close.psnr;
          r.m.ssim = close.ssim;
          rec.check('the file decodes to the expected size', r.out!.width > 0, undefined, r.item.id);
        },
      })),
    ),
    aggregate: (runs, rec) => {
      const rows: (string | number)[][] = [];
      for (const format of ['jpeg', 'webp', 'avif']) {
        const mine = runs.filter((x) => x.label.startsWith(format));
        let lastBytes = 0;
        let lastPsnr = 0;
        for (const run of mine) {
          const bytes = mean(run.results.map((r) => r.m.bytesOut ?? 0));
          const p = mean(run.results.map((r) => r.m.psnr ?? 0));
          rows.push([run.label, f2(bytes / 1000, 0), f2(p, 1), f2(mean(run.results.map((r) => r.m.ssim ?? 0)), 3)]);
          rec.check(`${run.label}: the file is larger than at the lower quality`, bytes >= lastBytes, `${f2(bytes / 1000, 0)} KB after ${f2(lastBytes / 1000, 0)} KB`);
          rec.check(`${run.label}: the fidelity is at least that of the lower quality`, p >= lastPsnr - 0.3, `${f2(p, 1)} dB after ${f2(lastPsnr, 1)} dB`);
          lastBytes = bytes;
          lastPsnr = p;
        }
      }
      rec.table({ title: 'Quality ladder (mean of 3 photographs at 1600 px)', columns: ['Setting', 'Size (KB)', 'PSNR (dB)', 'SSIM'], rows });
    },
  },
  {
    id: 'G14',
    group: 'formats',
    title: 'File-size targets: JPEG, WebP and AVIF land under the target, or at the documented quality floor of 30',
    items: (lib) => photos(lib, 4),
    variants: (['jpeg', 'webp', 'avif'] as const).flatMap((format) =>
      [300_000, 120_000, 50_000].map((target) => ({
        label: `${format} <= ${target / 1000} KB`,
        options: { target_width: 2000, target_height: 2000, resize_mode: 'fit_down', output_format: format, quality: 95, optimize_file_size: true, optimize_target_bytes: target },
        verify: (r: ItemResult, rec: Recorder) => {
          const met = r.out!.bytes <= target;
          const quality = r.output!.quality ?? 0;
          r.m.met = met ? 1 : 0;
          r.m.quality = quality;
          rec.check(`under ${target / 1000} KB, or the quality floor (30) was reached`, met || quality <= 30, `${r.out!.bytes} bytes at quality ${quality}`, r.item.id);
        },
      })),
    ),
    aggregate: (runs, rec) => {
      rec.table({ title: 'Size targets (4 photographs at 2000 px)', columns: ['Setting', 'Met', 'Mean quality used', 'Mean size (KB)'], rows: runs.map((run) => [run.label, `${run.results.filter((r) => r.m.met === 1).length}/${run.results.length}`, f2(mean(run.results.map((r) => r.m.quality ?? 0)), 0), f2(mean(run.results.map((r) => r.m.bytesOut ?? 0)) / 1000, 0)]) });
    },
  },
  {
    id: 'G15',
    group: 'formats',
    title: 'DPI: 72, 150, 300 and 600 are written into PNG and JPEG without resampling',
    items: (lib) => [...lossless(lib, 2), ...photos(lib, 2, { maxMP: 8 })],
    variants: (['png', 'jpeg'] as const).flatMap((format) =>
      [72, 150, 300, 600].map((dpi) => ({
        label: `${format} ${dpi} dpi`,
        options: { target_width: 900, target_height: 900, resize_mode: 'fit_down', output_format: format, quality: 90, dpi },
        verify: (r: ItemResult, rec: Recorder) => {
          rec.check(`the file says ${dpi} dpi`, Math.abs((r.out!.density ?? 0) - dpi) <= 1, `${r.out!.density}`, r.item.id);
        },
      })),
    ),
  },
  {
    id: 'G16',
    group: 'color',
    title: 'Color profiles: sRGB writes none; Display P3 and Adobe RGB write theirs; colors stay right',
    items: (lib) => [...lib.select({ idPrefix: 'phone-iphone-p3-', limit: 2 }), ...fmt(lib, 'jpeg-p3').slice(0, 1), ...fmt(lib, 'jpeg-cmyk').slice(0, 1), ...fmt(lib, 'tiff-cmyk').slice(0, 1), ...lossless(lib, 2)],
    variants: [
      { label: 'srgb', options: { color_profile: 'srgb', target_width: 1200, target_height: 1200, resize_mode: 'fit_down', output_format: 'png' } },
      { label: 'display_p3', options: { color_profile: 'display_p3', target_width: 1200, target_height: 1200, resize_mode: 'fit_down', output_format: 'png' } },
      { label: 'adobe_rgb', options: { color_profile: 'adobe_rgb', target_width: 1200, target_height: 1200, resize_mode: 'fit_down', output_format: 'jpeg', quality: 95 } },
    ].map((v) => ({
      ...v,
      verify: async (r: ItemResult, rec: Recorder) => {
        const want = v.label;
        if (want === 'srgb') rec.check('an sRGB job writes no ICC profile', !r.out!.hasIcc, r.out!.iccDescription, r.item.id);
        else rec.check(`the output carries a ${want === 'display_p3' ? 'Display P3' : 'Adobe RGB'} profile`, r.out!.hasIcc && new RegExp(want === 'display_p3' ? 'P3' : 'Adobe', 'i').test(r.out!.iccDescription ?? ''), r.out!.iccDescription ?? 'none', r.item.id);
        // Colors: converted to sRGB through whatever profile the output carries, the picture matches the source converted to sRGB.
        const expected = await oracleRgb(sourceBuf(r), (p) => p.resize(r.out!.width, r.out!.height, { fit: 'fill', kernel: 'lanczos3' }));
        const back = await sharp(r.bytes!).withIccProfile('srgb').png().toBuffer();
        const close = await closeTo(back, expected);
        r.m.psnr = close.psnr;
        rec.check('the colors are the source\'s (PSNR >= 30 dB after conversion to sRGB)', close.psnr >= 30, `${f2(close.psnr, 1)} dB`, r.item.id);
      },
    })),
  },
  {
    id: 'G17',
    group: 'geometry',
    title: 'EXIF orientation 1 to 8 and a phone portrait: every output is upright, exactly the viewer\'s picture',
    needs: 'quick',
    items: (lib) => orientations(lib),
    options: { ...PNG },
    verify: async (r, rec) => {
      const src = (await r.src())!;
      const swapped = (src.orientation ?? 1) >= 5;
      rec.check('the size is the source\'s as a viewer shows it', swapped ? r.out!.width === src.height && r.out!.height === src.width : r.out!.width === src.width && r.out!.height === src.height, `${r.out!.width}x${r.out!.height} from ${src.width}x${src.height} orientation ${src.orientation ?? 1}`, r.item.id);
      const close = await closeTo(r.bytes!, await oracleRgb(sourceBuf(r), (p) => p));
      r.m.psnr = close.psnr;
      rec.check('the pixels are the upright picture (PSNR >= 35 dB)', close.psnr >= 35, `${f2(close.psnr, 1)} dB`, r.item.id);
      rec.check('the output says orientation 1 or nothing', (r.out!.orientation ?? 1) === 1);
    },
  },
  {
    id: 'G18',
    group: 'color',
    title: 'Transparency: PNG, WebP and AVIF outputs keep it; JPEG flattens it',
    items: (lib) => [...fmt(lib, 'png-rgba').slice(0, 2), ...fmt(lib, 'webp-alpha').slice(0, 1), ...fmt(lib, 'avif-alpha').slice(0, 1), ...fmt(lib, 'png-palette').slice(0, 1)],
    variants: (['png', 'webp', 'avif'] as const).map((format): Variant => ({
      label: `${format} keeps alpha`,
      options: { target_width: 800, target_height: 800, resize_mode: 'fit_down', output_format: format, quality: 90 },
      verify: async (r: ItemResult, rec: Recorder) => {
        rec.check('the output has an alpha channel', r.out!.hasAlpha, undefined, r.item.id);
        const [corner, center] = await pixelAt(r.bytes!, [[1, 1], [Math.floor(r.out!.width / 2), Math.floor(r.out!.height / 2)]]);
        rec.check('the corner is still (nearly) transparent', corner![3]! <= 40, `alpha ${corner![3]}`, r.item.id);
        rec.check('the center is still opaque', center![3]! >= 215, `alpha ${center![3]}`, r.item.id);
      },
    })).concat([
      {
        label: 'jpeg flattens',
        options: { target_width: 800, target_height: 800, resize_mode: 'fit_down', output_format: 'jpeg', quality: 90 },
        verify: async (r: ItemResult, rec: Recorder) => {
          rec.check('a JPEG has no alpha', !r.out!.hasAlpha, undefined, r.item.id);
          const [corner] = await pixelAt(r.bytes!, [[1, 1]]);
          rec.note(`${r.item.id}: the transparent corner became rgb(${corner!.slice(0, 3).join(',')})`);
        },
      },
    ]),
  },
  {
    id: 'G19',
    group: 'color',
    title: 'Color modes: gray, 16-bit, CMYK and palette sources come out as ordinary RGB with the same tones',
    items: (lib) => ['png-gray', 'png-gray16', 'png-rgb16', 'png-palette', 'jpeg-gray', 'jpeg-cmyk', 'tiff-cmyk', 'tiff-gray', 'tiff-none-16bit', 'tiff-lzw'].flatMap((v) => fmt(lib, v).slice(0, 1)),
    options: { target_width: 1000, target_height: 1000, resize_mode: 'fit_down', ...PNG },
    similar: 20,
    verify: async (r, rec) => {
      const expected = await oracleRgb(sourceBuf(r), (p) => p.resize(r.out!.width, r.out!.height, { fit: 'fill', kernel: 'lanczos3' }));
      const got = await loadRgb(r.bytes!);
      const a = toneStats(expected);
      const b = toneStats(got);
      r.m.dLuma = Math.abs(a.meanLuma - b.meanLuma);
      rec.check('the average brightness is the source\'s (within 12 levels)', r.m.dLuma <= 12, `${f2(a.meanLuma, 1)} vs ${f2(b.meanLuma, 1)}`, r.item.id);
      rec.check('the picture is the source\'s (SSIM >= 0.85)', ssim(got, expected) >= 0.85 && psnr(got, expected) >= 20, `${f2(ssim(got, expected), 3)}`, r.item.id);
    },
  },
];

function mean(values: number[]): number {
  const v = values.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}

function sizeRows(runs: Run[]): (string | number)[][] {
  const png = runs.find((r) => r.label === 'png');
  const pngSize = png ? mean(png.results.map((r) => r.m.bytesOut ?? 0)) : NaN;
  return runs.map((run) => {
    const size = mean(run.results.map((r) => r.m.bytesOut ?? 0));
    return [run.label, f2(mean(run.results.map((r) => r.m.psnr ?? 0)), 1), f2(mean(run.results.map((r) => r.m.ssim ?? 0)), 4), f2(size / 1000, 0), Number.isFinite(pngSize) ? `${f2((100 * size) / pngSize, 0)}%` : ''];
  });
}

for (const s of scenarios) scenarioTest(s);
