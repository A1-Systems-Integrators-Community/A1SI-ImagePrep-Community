// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Tone, colour, noise, sharpness, lens and scan corrections, effects and the watermark. Where the library holds a
 * damaged copy of a picture beside its clean reference (library/derived/defect-*, ref-*), a correction is measured
 * against the truth: the damaged file goes through the job, and the output must be closer to the reference by a
 * measurement that does not depend on the app (noise estimate, sharpness, tone statistics, tilt of a page of text).
 * Where there is no reference, the direction of the change is what is checked.
 */
import { test } from '@playwright/test';
import sharp from 'sharp';
import type { Json } from './lib/api';
import { loadRgb, loadRgbAt, noiseSigma, psnr, sharpness, skewDegrees, ssim, toGray, toneStats, type Rgb, type ToneStats } from './lib/metrics';
import { defects, kodak, photos } from './lib/pick';
import { fmt as f2, type Recorder } from './lib/recorder';
import { scenarioTest, type ItemResult, type JobScenario, type Run, type Variant } from './lib/scenario';


const PNG: Json = { output_format: 'png', quality: 100 };
const mean = (v: number[]): number => {
  const x = v.filter(Number.isFinite);
  return x.length ? x.reduce((a, b) => a + b, 0) / x.length : NaN;
};

/** The source and the output as pixels on the output's grid. */
async function pair(r: ItemResult): Promise<{ src: Rgb; out: Rgb }> {
  const out = await loadRgb(r.bytes!);
  const src = await loadRgbAt(r.srcBuf(), out.width, out.height);
  return { src, out };
}

// -- direction of change: tone and colour (no reference needed) ------------------------------------------------------

interface Direction {
  label: string;
  options: Json;
  /** The setting changes colour: a black-and-white source has none to change, and is not asked to. */
  needsColour?: boolean;
  /** What must be true of the output's statistics relative to the source's. */
  holds: (before: ToneStats, after: ToneStats) => { ok: boolean; detail: string };
}

const up = (what: string, pick: (s: ToneStats) => number, by: number) => (a: ToneStats, b: ToneStats) => ({ ok: pick(b) - pick(a) >= by, detail: `${what} ${f2(pick(a), 1)} -> ${f2(pick(b), 1)}` });
const down = (what: string, pick: (s: ToneStats) => number, by: number) => (a: ToneStats, b: ToneStats) => ({ ok: pick(a) - pick(b) >= by, detail: `${what} ${f2(pick(a), 1)} -> ${f2(pick(b), 1)}` });

const luma = (s: ToneStats): number => s.meanLuma;
const spread = (s: ToneStats): number => s.stdLuma;
const sat = (s: ToneStats): number => s.meanSaturation * 100;
const red = (s: ToneStats): number => s.mean[0];
const green = (s: ToneStats): number => s.mean[1];
const blue = (s: ToneStats): number => s.mean[2];
const range = (s: ToneStats): number => s.p99 - s.p1;

function directional(id: string, title: string, needs: JobScenario['needs'], list: Direction[]): JobScenario {
  const first = new Map<string, Direction>(list.map((d) => [d.label, d]));
  return {
    id,
    group: 'adjustments',
    title,
    needs,
    items: (lib) => [...kodak(lib, 4), ...photos(lib, 2, { maxMP: 12 })],
    variants: list.map((d): Variant => ({
      label: d.label,
      options: { ...d.options, target_width: 1000, target_height: 1000, resize_mode: 'fit_down', ...PNG },
      verify: async (r, rec) => {
        const { src, out } = await pair(r);
        const before = toneStats(src);
        const after = toneStats(out);
        r.m.dLuma = after.meanLuma - before.meanLuma;
        r.m.dSpread = after.stdLuma - before.stdLuma;
        r.m.dSat = (after.meanSaturation - before.meanSaturation) * 100;
        if (d.needsColour && before.meanSaturation < 0.02) {
          rec.note(`${r.item.id}: a black-and-white picture has no colour to change; not asked`);
          return;
        }
        const verdict = first.get(d.label)!.holds(before, after);
        rec.check(`${d.label}: ${verdict.detail}`, verdict.ok, undefined, r.item.id);
      },
    })),
    aggregate: (runs, rec) => {
      rec.table({ title: 'Mean change per setting (output minus source)', columns: ['Setting', 'Brightness', 'Contrast (std)', 'Saturation (%)'], rows: runs.map((run) => [run.label, f2(mean(run.results.map((r) => r.m.dLuma ?? NaN)), 1), f2(mean(run.results.map((r) => r.m.dSpread ?? NaN)), 1), f2(mean(run.results.map((r) => r.m.dSat ?? NaN)), 1)]) });
    },
  };
}

const toneScenario = directional('T01', 'Tone: brightness, contrast, exposure, gamma, shadows, highlights, levels and tone curves move the picture the way their names say', 'quick', [
  { label: 'brightness +30', options: { brightness: 30 }, holds: up('mean luma', luma, 6) },
  { label: 'brightness -30', options: { brightness: -30 }, holds: down('mean luma', luma, 6) },
  { label: 'contrast +50', options: { contrast_adjust: 50 }, holds: up('luma spread', spread, 3) },
  { label: 'contrast -50', options: { contrast_adjust: -50 }, holds: down('luma spread', spread, 3) },
  { label: 'exposure +1 EV', options: { exposure_ev: 1 }, holds: up('mean luma', luma, 10) },
  { label: 'exposure -1 EV', options: { exposure_ev: -1 }, holds: down('mean luma', luma, 10) },
  { label: 'gamma 0.6 (brighter)', options: { gamma: 0.6 }, holds: up('mean luma', luma, 6) },
  { label: 'gamma 1.6 (darker)', options: { gamma: 1.6 }, holds: down('mean luma', luma, 6) },
  { label: 'shadows +60', options: { shadows: 60 }, holds: up('mean luma', luma, 1) },
  { label: 'highlights -60', options: { highlights: -60 }, holds: down('brightest 1% of the picture (luma)', (s) => s.p99, 1) },
  { label: 'auto levels', options: { auto_levels: true }, holds: up('used range', range, 0) },
  { label: 'auto contrast', options: { auto_contrast: true }, holds: up('used range', range, 0) },
  { label: 'histogram equalisation', options: { histogram_equalization: true }, holds: up('used range', range, 0) },
  { label: 'tone curve s_curve', options: { tone_curve_preset: 's_curve' }, holds: up('luma spread', spread, 1) },
  { label: 'tone curve high_contrast', options: { tone_curve_preset: 'high_contrast' }, holds: up('luma spread', spread, 2) },
  { label: 'tone curve low_contrast', options: { tone_curve_preset: 'low_contrast' }, holds: down('luma spread', spread, 2) },
  { label: 'tone curve brighten_shadows', options: { tone_curve_preset: 'brighten_shadows' }, holds: up('mean luma', luma, 1) },
  { label: 'tone curve darken_highlights', options: { tone_curve_preset: 'darken_highlights' }, holds: down('mean luma', luma, 1) },
]);

const colourScenario = directional('T02', 'Colour: saturation, vibrance, temperature and tint move the colours the way their names say', undefined, [
  { label: 'saturation +60', needsColour: true, options: { saturation_adjust: 60 }, holds: up('saturation %', sat, 2) },
  { label: 'saturation -60', needsColour: true, options: { saturation_adjust: -60 }, holds: down('saturation %', sat, 2) },
  { label: 'saturation -100 (grey)', needsColour: true, options: { saturation_adjust: -100 }, holds: (_a, b) => ({ ok: b.meanSaturation < 0.04, detail: `saturation ${f2(b.meanSaturation * 100, 1)} %` }) },
  { label: 'vibrance +60', needsColour: true, options: { vibrance: 60 }, holds: up('saturation %', sat, 0.5) },
  { label: 'warmer (temperature +40)', needsColour: true, options: { color_temperature: 40 }, holds: (a, b) => ({ ok: red(b) - red(a) >= 3 && blue(a) - blue(b) >= 3, detail: `red ${f2(red(a), 0)}->${f2(red(b), 0)}, blue ${f2(blue(a), 0)}->${f2(blue(b), 0)}` }) },
  { label: 'cooler (temperature -40)', needsColour: true, options: { color_temperature: -40 }, holds: (a, b) => ({ ok: blue(b) - blue(a) >= 3 && red(a) - red(b) >= 3, detail: `red ${f2(red(a), 0)}->${f2(red(b), 0)}, blue ${f2(blue(a), 0)}->${f2(blue(b), 0)}` }) },
  { label: 'tint +40 (towards magenta: less green)', needsColour: true, options: { tint_adjust: 40 }, holds: (a, b) => ({ ok: green(a) - green(b) >= 2, detail: `green ${f2(green(a), 1)}->${f2(green(b), 1)}` }) },
  { label: 'tint -40 (towards green: more green)', needsColour: true, options: { tint_adjust: -40 }, holds: (a, b) => ({ ok: green(b) - green(a) >= 2, detail: `green ${f2(green(a), 1)}->${f2(green(b), 1)}` }) },
]);

// -- corrections measured against the clean reference -----------------------------------------------------------------

interface Correction {
  id: string;
  title: string;
  kind: string;
  needs?: JobScenario['needs'];
  variants: { label: string; options: Json }[];
  /** The measurement, and which way is better. */
  measure: { name: string; of: (rgb: Rgb) => number; better: 'lower' | 'higher' };
  /** The smallest relative improvement over the damaged file (default 10%). */
  gain?: number;
  /** The correction is exact: the output must match the clean original to at least this PSNR (dB), and `measure` is only reported. */
  restoresPsnr?: number;
  /** Also require the output to be no further from the reference (PSNR) than the damaged file, within this many dB: per setting, or undefined for no such rule. */
  noWorseThanDb?: number | ((label: string) => number | undefined);
  items?: JobScenario['items'];
}

function correction(c: Correction): JobScenario {
  return {
    id: c.id,
    group: 'corrections',
    title: c.title,
    needs: c.needs,
    items: c.items ?? ((lib) => defects(lib, c.kind)),
    similar: false,
    variants: c.variants.map((v): Variant => ({
      label: v.label,
      options: { ...v.options, ...PNG },
      dims: null,
      verify: async (r, rec, session) => {
        const out = await loadRgb(r.bytes!);
        const damaged = await loadRgbAt(r.srcBuf(), out.width, out.height);
        const refItem = r.item.reference ? session.lib.find(r.item.reference) : undefined;
        const reference = refItem?.present ? await loadRgbAt((await import('node:fs')).readFileSync(refItem.file), out.width, out.height) : null;
        const before = c.measure.of(damaged);
        const after = c.measure.of(out);
        const gain = c.gain ?? 0.1;
        const improved = c.measure.better === 'lower' ? after <= before * (1 - gain) : after >= before * (1 + gain) || (before <= 0 && after > before);
        r.m.before = before;
        r.m.after = after;
        if (reference) {
          r.m.psnrDamaged = psnr(damaged, reference);
          r.m.psnrOut = psnr(out, reference);
          r.m.ssimOut = ssim(out, reference);
          r.m.ssimDamaged = ssim(damaged, reference);
        }
        if (c.restoresPsnr !== undefined) {
          rec.check(`${v.label}: restores the clean original (PSNR over ${c.restoresPsnr} dB; the damaged file is at ${reference ? f2(r.m.psnrDamaged!, 1) : '?'} dB)`, reference !== null && r.m.psnrOut! >= c.restoresPsnr, reference ? `${f2(r.m.psnrOut!, 1)} dB` : 'no reference picture in the library', r.item.id);
        } else {
          rec.check(`${v.label}: ${c.measure.name} ${f2(before, 2)} -> ${f2(after, 2)} (${c.measure.better} is better by at least ${Math.round(gain * 100)}%)`, improved, undefined, r.item.id);
        }
        const slack = typeof c.noWorseThanDb === 'function' ? c.noWorseThanDb(v.label) : c.noWorseThanDb;
        if (reference && slack !== undefined) rec.check(`${v.label}: no further from the clean original than the damaged file (PSNR)`, r.m.psnrOut! >= r.m.psnrDamaged! - slack, `${f2(r.m.psnrDamaged!, 1)} -> ${f2(r.m.psnrOut!, 1)} dB`, r.item.id);
      },
    })),
    aggregate: (runs: Run[], rec: Recorder) => {
      rec.table({
        title: `Correction of "${c.kind}" damage (means over ${runs[0]?.results.length ?? 0} files)`,
        columns: ['Setting', `${c.measure.name} damaged`, `${c.measure.name} corrected`, 'PSNR to original, damaged (dB)', 'PSNR to original, corrected (dB)', 'SSIM to original, damaged', 'SSIM to original, corrected'],
        rows: runs.map((run) => [run.label, f2(mean(run.results.map((r) => r.m.before ?? NaN)), 2), f2(mean(run.results.map((r) => r.m.after ?? NaN)), 2), f2(mean(run.results.map((r) => r.m.psnrDamaged ?? NaN)), 1), f2(mean(run.results.map((r) => r.m.psnrOut ?? NaN)), 1), f2(mean(run.results.map((r) => r.m.ssimDamaged ?? NaN)), 3), f2(mean(run.results.map((r) => r.m.ssimOut ?? NaN)), 3)]),
      });
    },
  };
}

const sigma = (rgb: Rgb): number => noiseSigma(toGray(rgb));
const sharpOf = (rgb: Rgb): number => sharpness(toGray(rgb));

const corrections: JobScenario[] = [
  correction({
    id: 'C01',
    title: 'Denoise: six methods remove the noise added to a clean photograph and move it back towards the original',
    kind: 'noise',
    needs: 'quick',
    variants: ['bilateral', 'nlm', 'gaussian', 'median', 'wavelet', 'tv'].map((m) => ({ label: m, options: { denoise_method: m, denoise_strength: 35 } })),
    measure: { name: 'noise estimate', of: sigma, better: 'lower' },
    gain: 0.25,
    // The edge-preserving methods must move the picture towards the original; a plain blur or median removes the noise
    // and detail alike, so for those the noise estimate is the whole rule (the table shows what they cost).
    noWorseThanDb: (label) => (['bilateral', 'nlm', 'wavelet', 'tv'].includes(label) ? 1.5 : undefined),
  }),
  correction({
    id: 'C02',
    title: 'Sharpen and deblur: unsharp mask, clarity and both deconvolution methods restore a blurred photograph',
    kind: 'blur',
    needs: 'quick',
    variants: [
      { label: 'unsharp mask 150 / 1.5', options: { sharpen_amount: 150, sharpen_radius: 1.5, sharpen_threshold: 0 } },
      { label: 'clarity 60', options: { clarity: 60 } },
      { label: 'deconvolution wiener', options: { deconvolution_sharpen: true, deconvolution_method: 'wiener', deconvolution_sigma: 2.2 } },
      { label: 'deconvolution richardson-lucy', options: { deconvolution_sharpen: true, deconvolution_method: 'rl', deconvolution_sigma: 2.2 } },
    ],
    measure: { name: 'sharpness', of: sharpOf, better: 'higher' },
    gain: 0.1,
  }),
  correction({
    id: 'C03',
    title: 'Under-exposure: levels, contrast, exposure and gamma bring a dark photograph back to the original\'s brightness',
    kind: 'dark',
    variants: [
      { label: 'auto levels', options: { auto_levels: true } },
      { label: 'exposure +1.2 EV', options: { exposure_ev: 1.2 } },
      { label: 'gamma 0.5', options: { gamma: 0.5 } },
      { label: 'shadows +80', options: { shadows: 80 } },
    ],
    measure: { name: 'distance of mean luma from the original', of: () => NaN, better: 'lower' },
  }),
  correction({
    id: 'C04',
    title: 'Over-exposure: exposure, gamma and highlight recovery bring a bright photograph back',
    kind: 'bright',
    variants: [
      { label: 'exposure -0.8 EV', options: { exposure_ev: -0.8 } },
      { label: 'gamma 2', options: { gamma: 2 } },
      { label: 'highlights -70', options: { highlights: -70 } },
    ],
    measure: { name: 'distance of mean luma from the original', of: () => NaN, better: 'lower' },
  }),
  correction({
    id: 'C05',
    title: 'Faded photograph: restore-faded, levels and saturation recover contrast and colour',
    kind: 'faded',
    variants: [
      { label: 'restore faded', options: { restore_faded: true, restore_faded_strength: 70 } },
      { label: 'auto levels + saturation +40', options: { auto_levels: true, saturation_adjust: 40 } },
    ],
    measure: { name: 'luma spread', of: (rgb) => toneStats(rgb).stdLuma, better: 'higher' },
    gain: 0.1,
  }),
  correction({
    id: 'C06',
    title: 'Haze: dehaze and auto contrast restore contrast',
    kind: 'hazy',
    variants: [
      { label: 'dehaze 70', options: { dehaze: true, dehaze_strength: 70 } },
      { label: 'auto contrast', options: { auto_contrast: true } },
    ],
    measure: { name: 'luma spread', of: (rgb) => toneStats(rgb).stdLuma, better: 'higher' },
    gain: 0.1,
  }),
  correction({
    id: 'C07',
    title: 'Colour cast: auto white balance and cast removal level the channels',
    kind: 'cast',
    needs: 'quick',
    variants: [
      { label: 'auto white balance', options: { auto_white_balance: true } },
      { label: 'remove colour cast (auto)', options: { remove_color_cast: true, color_cast_target: 'auto' } },
    ],
    measure: { name: 'spread of the channel means', of: (rgb) => toneStats(rgb).castSpread, better: 'lower' },
    gain: 0.3,
  }),
  {
    id: 'C08',
    group: 'corrections',
    title: 'Scanned border: auto trim cuts the white margin back to the picture (the original\'s size, within a few pixels)',
    items: (lib) => defects(lib, 'border'),
    options: { auto_trim: true, auto_trim_fuzz: 12, ...PNG },
    similar: false,
    dims: null,
    verify: async (r, rec, session) => {
      const reference = session.lib.get(r.item.reference!);
      const ref = await sharp(reference.file).metadata();
      const damaged = await sharp(r.srcBuf()).metadata();
      rec.check(`the border was cut: ${damaged.width}x${damaged.height} -> ${r.out!.width}x${r.out!.height}, the original is ${ref.width}x${ref.height} (within 8 px)`, Math.abs(r.out!.width - ref.width!) <= 8 && Math.abs(r.out!.height - ref.height!) <= 8, undefined, r.item.id);
    },
  },
  correction({
    id: 'C09',
    title: 'Film negative: invert-negative restores the original to the pixel',
    kind: 'negative',
    variants: [{ label: 'invert negative', options: { invert_negative: true } }],
    measure: { name: 'mean luma', of: (rgb) => toneStats(rgb).meanLuma, better: 'higher' },
    restoresPsnr: 60,
  }),
  correction({
    id: 'C10',
    title: 'Vignetting: lens vignette correction lifts the corners',
    kind: 'vignette',
    variants: [{ label: 'vignette correction 70', options: { lens_vignette_correction: true, lens_vignette_strength: 70 } }],
    measure: {
      name: 'corner brightness / centre brightness',
      of: (rgb) => {
        const g = toGray(rgb);
        const at = (x0: number, y0: number, w: number, h: number): number => {
          let s = 0;
          for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) s += g.data[y * g.width + x]!;
          return s / (w * h);
        };
        const w = Math.floor(g.width / 10);
        const h = Math.floor(g.height / 10);
        const corners = (at(0, 0, w, h) + at(g.width - w, 0, w, h) + at(0, g.height - h, w, h) + at(g.width - w, g.height - h, w, h)) / 4;
        return corners / Math.max(1, at(Math.floor(g.width * 0.45), Math.floor(g.height * 0.45), w, h));
      },
      better: 'higher',
    },
    gain: 0.05,
  }),
];

// Brightness corrections measure the distance from the original's mean luma, so they need the reference: replace the placeholder measure.
for (const s of corrections.filter((x) => x.id === 'C03' || x.id === 'C04')) {
  const originalVariants = s.variants as Variant[];
  s.variants = originalVariants.map((v) => ({
    ...v,
    verify: async (r: ItemResult, rec: Recorder, session) => {
      const out = await loadRgb(r.bytes!);
      const damaged = await loadRgbAt(r.srcBuf(), out.width, out.height);
      const refItem = session.lib.get(r.item.reference!);
      const ref = await loadRgbAt((await import('node:fs')).readFileSync(refItem.file), out.width, out.height);
      const target = toneStats(ref).meanLuma;
      const before = Math.abs(toneStats(damaged).meanLuma - target);
      const after = Math.abs(toneStats(out).meanLuma - target);
      r.m.before = before;
      r.m.after = after;
      r.m.psnrDamaged = psnr(damaged, ref);
      r.m.psnrOut = psnr(out, ref);
      rec.check(`${v.label}: distance of the mean brightness from the original ${f2(before, 1)} -> ${f2(after, 1)} (smaller by at least 10%: clipped highlights cannot be rebuilt)`, after <= before * 0.9, undefined, r.item.id);
    },
  }));
}

// -- text and scans ----------------------------------------------------------------------------------------------------

const scanScenarios: JobScenario[] = [
  {
    id: 'C11',
    group: 'corrections',
    title: 'A page scanned 2.5 degrees crooked: deskew straightens the text lines',
    needs: 'quick',
    items: (lib) => lib.select({ idPrefix: 'doc-page-skew' }),
    options: { deskew: true, ...PNG },
    similar: false,
    dims: null,
    verify: async (r, rec) => {
      const before = await skewDegrees(r.srcBuf());
      const after = await skewDegrees(r.bytes!);
      r.m.before = Math.abs(before);
      r.m.after = Math.abs(after);
      rec.table({ title: 'Tilt of the text lines', columns: ['File', 'Before (degrees)', 'After (degrees)'], rows: [[r.item.id, before, after]] });
      rec.check(`the tilt was ${before} degrees and is now ${after} (within 0.7)`, Math.abs(after) <= 0.7 && Math.abs(before) >= 1.5, undefined, r.item.id);
    },
  },
  {
    id: 'C12',
    group: 'corrections',
    title: 'A poor scan of a page: binarise gives black text on white, despeckle and auto-contrast clean it',
    items: (lib) => lib.select({ idPrefix: 'doc-page-scan' }),
    variants: [
      {
        label: 'binarize (otsu)',
        options: { binarize: true, binarize_method: 'otsu', ...PNG },
        verify: async (r: ItemResult, rec: Recorder) => {
          const g = toGray(await loadRgb(r.bytes!));
          let extreme = 0;
          for (const v of g.data) if (v < 30 || v > 225) extreme += 1;
          const share = extreme / g.data.length;
          rec.check('at least 97% of the pixels are black or white', share >= 0.97, f2(share * 100, 1) + ' %', r.item.id);
          let dark = 0;
          for (const v of g.data) if (v < 128) dark += 1;
          const ink = dark / g.data.length;
          rec.check('the ink is a small share of the page (1% to 25%)', ink > 0.01 && ink < 0.25, f2(ink * 100, 1) + ' %', r.item.id);
        },
      },
      { label: 'despeckle', options: { despeckle: true, despeckle_strength: 60, ...PNG }, verify: async (r: ItemResult, rec: Recorder) => {
          const out = await loadRgb(r.bytes!);
          const damaged = await loadRgbAt(r.srcBuf(), out.width, out.height);
          rec.check('the noise estimate is lower', noiseSigma(toGray(out)) < noiseSigma(toGray(damaged)), `${f2(noiseSigma(toGray(damaged)), 2)} -> ${f2(noiseSigma(toGray(out)), 2)}`, r.item.id);
        } },
      { label: 'remove colour cast + auto contrast', options: { remove_color_cast: true, auto_contrast: true, ...PNG }, verify: async (r: ItemResult, rec: Recorder) => {
          const out = toneStats(await loadRgb(r.bytes!));
          rec.check('the yellow paper cast is gone (channel means within 25 of each other)', out.castSpread <= 25, f2(out.castSpread, 1), r.item.id);
        } },
    ],
    similar: false,
    dims: null,
  },
];

// -- effects ----------------------------------------------------------------------------------------------------------

const effects: JobScenario[] = [
  {
    id: 'E01',
    group: 'effects',
    title: 'Text watermark: appears in the chosen corner at the chosen opacity and leaves the rest of the picture alone',
    needs: 'quick',
    items: (lib) => [...kodak(lib, 3), ...photos(lib, 2, { maxMP: 10 })],
    variants: [
      { label: 'bottom right', options: { watermark_text: 'A1SI PROOF', watermark_position: 'bottom_right', watermark_opacity: 0.7, watermark_color: '#ffffff' } },
      { label: 'top left, black', options: { watermark_text: 'A1SI PROOF', watermark_position: 'top_left', watermark_opacity: 0.7, watermark_color: '#000000' } },
      { label: 'centre', options: { watermark_text: 'A1SI PROOF', watermark_position: 'center', watermark_opacity: 0.5, watermark_color: '#ffff00' } },
    ].map((v): Variant => ({
      ...v,
      options: { ...v.options, target_width: 1000, target_height: 1000, resize_mode: 'fit_down', ...PNG },
      similar: 18,
      verify: async (r, rec) => {
        const { src, out } = await pair(r);
        // Where the picture changed: the centre of the pixels that differ by more than 40 levels (a resampling difference on a
        // sharp edge is smaller than that, text drawn at 50% opacity over most pictures is not).
        let changed = 0;
        let sx = 0;
        let sy = 0;
        for (let y = 0; y < out.height; y++) {
          for (let x = 0; x < out.width; x++) {
            const i = (y * out.width + x) * 3;
            const d = Math.max(Math.abs(out.data[i]! - src.data[i]!), Math.abs(out.data[i + 1]! - src.data[i + 1]!), Math.abs(out.data[i + 2]! - src.data[i + 2]!));
            if (d > 40) {
              changed += 1;
              sx += x;
              sy += y;
            }
          }
        }
        rec.check('the watermark changed some pixels', changed > 80, `${changed} px`, r.item.id);
        const share = changed / (out.width * out.height);
        rec.check('and only a small part of the picture (under 15%)', share < 0.15, f2(share * 100, 2) + ' %', r.item.id);
        const cx = changed ? sx / changed / out.width : 0.5;
        const cy = changed ? sy / changed / out.height : 0.5;
        const where = v.label.startsWith('bottom') ? cx > 0.55 && cy > 0.55 : v.label.startsWith('top') ? cx < 0.45 && cy < 0.45 : Math.abs(cx - 0.5) < 0.15 && Math.abs(cy - 0.5) < 0.15;
        rec.check(`it sits at ${v.label}`, where, `centre at ${f2(cx, 2)}, ${f2(cy, 2)} of the picture`, r.item.id);
        r.m.share = share * 100;
      },
    })),
  },
  {
    id: 'E02',
    group: 'effects',
    title: 'Film grain adds noise in proportion to its intensity; red-eye and content dewarp complete cleanly',
    items: (lib) => [...kodak(lib, 3), ...photos(lib, 2, { maxMP: 10 })],
    variants: [
      { label: 'grain 20', options: { film_grain: true, film_grain_intensity: 20, film_grain_size: 1.5 } },
      { label: 'grain 60', options: { film_grain: true, film_grain_intensity: 60, film_grain_size: 1.5 } },
      { label: 'red-eye removal', options: { red_eye_removal: true } },
      { label: 'content dewarp 50', options: { content_dewarp: true, content_dewarp_strength: 50 } },
    ].map((v): Variant => ({
      ...v,
      options: { ...v.options, target_width: 1000, target_height: 1000, resize_mode: 'fit_down', ...PNG },
      similar: 20,
      dims: null,
      verify: async (r, rec) => {
        const { src, out } = await pair(r);
        const a = noiseSigma(toGray(src));
        const b = noiseSigma(toGray(out));
        r.m.sigmaBefore = a;
        r.m.sigmaAfter = b;
        if (v.label.startsWith('grain')) rec.check(`${v.label}: the noise estimate rises`, b > a * 1.03, `${f2(a, 2)} -> ${f2(b, 2)}`, r.item.id);
      },
    })),
    aggregate: (runs, rec) => {
      rec.table({ title: 'Noise estimate before and after', columns: ['Setting', 'Before', 'After'], rows: runs.map((run) => [run.label, f2(mean(run.results.map((r) => r.m.sigmaBefore ?? NaN)), 2), f2(mean(run.results.map((r) => r.m.sigmaAfter ?? NaN)), 2)]) });
      const grain = runs.filter((x) => x.label.startsWith('grain')).map((x) => mean(x.results.map((r) => r.m.sigmaAfter ?? NaN)));
      if (grain.length === 2) rec.check('more grain intensity gives more noise', grain[1]! > grain[0]!, `${f2(grain[0]!, 2)} then ${f2(grain[1]!, 2)}`);
    },
  },
  {
    id: 'E03',
    group: 'effects',
    title: 'Lens corrections and scan clean-up complete on photographs and keep the picture',
    needs: 'full',
    items: (lib) => photos(lib, 4, { maxMP: 10 }),
    variants: [
      { label: 'chromatic aberration removal', options: { lens_ca_removal: true, lens_ca_strength: 60 } },
      { label: 'purple fringe removal', options: { purple_fringe_removal: true, purple_fringe_strength: 60 } },
      { label: 'distortion correction k1 -0.05', options: { lens_distortion_correction: true, lens_distortion_k1: -0.05, lens_distortion_k2: 0 } },
      { label: 'moire removal', options: { moire_removal: true, moire_strength: 50 } },
      { label: 'descreen', options: { descreen: true, descreen_strength: 50 } },
      { label: 'dust and scratch removal', options: { dust_scratch_removal: true, dust_scratch_radius: 3, dust_scratch_threshold: 20 } },
    ].map((v): Variant => ({ ...v, options: { ...v.options, target_width: 1200, target_height: 1200, resize_mode: 'fit_down', ...PNG }, similar: 20, dims: null })),
  },
];

for (const s of [toneScenario, colourScenario, ...corrections, ...scanScenarios, ...effects]) scenarioTest(s);
