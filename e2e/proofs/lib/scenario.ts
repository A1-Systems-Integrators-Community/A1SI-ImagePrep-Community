// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The generic "put these library files in a batch and process them" proof. A scenario names its inputs and one or
 * more variants (a variant is a job: options, or a preset) and what must be true of each output; the runner does the
 * rest the way the app does: import (once per run), batch, job, wait, download every output and inspect it with a
 * decoder of its own. Every scenario gets the same baseline checks, so each proves the same things about format, size,
 * picture and metadata before its own checks.
 */
import { test } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import sharp from 'sharp';
import type { ApiImage, ApiJob, ApiOutput, Json } from './api';
import { KEEP_OUTPUTS, ONLY, PROFILE, inProfile, outputsDir, type Profile } from './env';
import { inspect, type Inspected } from './inspect';
import type { LibItem, Library } from './library';
import { contactSheet, dhash, hamming, loadRgb, loadRgbAt, ssim } from './metrics';
import { addedTo, proofModule } from './module';
import { expectedDims, type Size } from './oracle';
import { unique } from './pick';
import { Recorder } from './recorder';
import { getSession, type Session, type Imported } from './session';

export interface ItemResult {
  item: LibItem;
  imported: Imported;
  image: ApiImage;
  outputs: ApiOutput[];
  output?: ApiOutput;
  /** The first output's bytes: set while `verify` runs, then dropped (a large batch must not hold them all). */
  bytes?: Buffer;
  out?: Inspected;
  /** What `verify` measured for this item, for `aggregate`. */
  m: Record<string, number>;
  /** The source, inspected (lazily; null when sharp cannot decode the file). */
  src: () => Promise<Inspected | null>;
  srcBuf: () => Buffer;
  variant: Variant;
  job: ApiJob;
}

export interface Variant {
  label?: string;
  /** The job's options (the job's own fields: target_width, output_format...). */
  options?: Json;
  /** A system option preset, by name. */
  presetName?: string;
  /** A platform size preset, by name. */
  platformPreset?: string;
  expectStatus?: ApiJob['status'] | ApiJob['status'][];
  outputsPerImage?: number;
  /** The size every output must have: computed from the options when absent; null turns the check off. */
  dims?: ((r: ItemResult) => SizeTol | null | Promise<SizeTol | null>) | null;
  /** Expected output format; defaults to the job's output_format when it names one. */
  format?: string;
  /** Largest difference-hash distance (of 64) between source and output; false skips the picture check. */
  similar?: number | false;
  verify?: (r: ItemResult, rec: Recorder, session: Session) => Promise<void> | void;
}

/** A size, with the number of pixels it may be off by (a rounding in the last place). */
export type SizeTol = Size & { tol?: number };

export interface Run {
  variant: Variant;
  label: string;
  job: ApiJob;
  jobMs: number;
  results: ItemResult[];
}

export interface JobScenario extends Variant {
  id: string;
  group: string;
  title: string;
  /** The smallest profile this runs in (default standard). */
  needs?: Profile;
  items: (lib: Library, session: Session) => LibItem[];
  /** Several jobs over the same batch; each variant inherits the scenario's own fields it does not set. */
  variants?: Variant[] | ((session: Session) => Promise<Variant[]>);
  /** Called once with every run (one per variant). */
  aggregate?: (runs: Run[], rec: Recorder, session: Session) => Promise<void> | void;
  timeoutMs?: number;
  sheetMax?: number;
  /** Fewer present items than this skips the scenario (default 1). */
  minItems?: number;
}

const SHARP_FORMAT: Record<string, string> = { jpeg: 'jpeg', png: 'png', webp: 'webp', avif: 'heif' };

/** The scenario with what a module adds to it. */
function extended(s: JobScenario): JobScenario {
  const more = proofModule.extend?.[s.id];
  if (!more) return s;
  const { variants, aggregate } = s;
  const before = more.variants;
  return {
    ...s,
    title: more.title ?? s.title,
    items: (lib, session) => [...s.items(lib, session), ...addedTo(s.id, lib)],
    options: { ...s.options, ...more.options },
    variants: !before ? variants : typeof variants === 'function' ? async (session) => [...before, ...(await variants(session))] : [...before, ...(variants ?? [{}])],
    aggregate: async (runs, rec, session) => {
      await aggregate?.(runs, rec, session);
      await more.aggregate?.(runs, rec, session);
    },
  };
}

/** Registers a Playwright test for the scenario, unless this profile or PROOF_ONLY leaves it out. */
export function scenarioTest(scenario: JobScenario): void {
  const s = extended(scenario);
  if (!inProfile(s.needs) || (ONLY && !ONLY.test(`${s.id} ${s.title}`))) return;
  test(`${s.id} · ${s.title}`, async () => {
    test.setTimeout((s.timeoutMs ?? 15 * 60_000) * Math.max(1, Array.isArray(s.variants) ? Math.min(s.variants.length, 8) : 1) + 180_000);
    await runJobScenario(s);
  });
}

/** Registers a Playwright test around a hand-written proof (not a batch job), with the same profile filter. */
export function customTest(id: string, ownTitle: string, needs: Profile | undefined, timeoutMs: number, body: (rec: Recorder, session: Session) => Promise<void>, group = id.replace(/\d.*$/, '')): void {
  const title = proofModule.extend?.[id]?.title ?? ownTitle;
  if (!inProfile(needs) || (ONLY && !ONLY.test(`${id} ${title}`))) return;
  test(`${id} · ${title}`, async () => {
    test.setTimeout(timeoutMs + 120_000);
    const session = await getSession();
    const rec = new Recorder(id, group, title);
    rec.metric('profile', PROFILE);
    try {
      await body(rec, session);
    } catch (error) {
      rec.broke(error);
    }
    if (rec.skipReason && rec.record.checks.length === 0) {
      rec.finish('skipped');
      test.skip(true, rec.skipReason);
      return;
    }
    rec.finish();
  });
}

export function skipRecorded(rec: Recorder, reason: string): void {
  rec.note(reason);
  rec.finish('skipped');
  test.skip(true, reason);
}

async function lazySource(item: LibItem): Promise<Inspected | null> {
  try {
    return await inspect(fs.readFileSync(item.file));
  } catch {
    return null;
  }
}

/** The source's size as a viewer shows it (EXIF orientation applied). */
export async function uprightSize(r: Pick<ItemResult, 'src' | 'image' | 'item'>): Promise<Size | null> {
  const src = await r.src();
  if (src) return (src.orientation ?? 1) >= 5 ? { width: src.height, height: src.width } : { width: src.width, height: src.height };
  return null;
}

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

/** Options that change the framing, so a whole-picture hash comparison with the source no longer applies. */
function changesFraming(o: Json): boolean {
  return Boolean(
    (o.crop_mode && o.crop_mode !== 'none') || o.circle_crop || (typeof o.border_width === 'number' && o.border_width > 0) || o.aspect_ratio_pad || o.rotation_fixed || o.rotation_angle || o.flip_horizontal || o.flip_vertical || o.deskew || o.auto_trim || o.invert_negative || o.binarize || o.resize_mode === 'fill',
  );
}

export async function runJobScenario(s: JobScenario): Promise<void> {
  const session = await getSession();
  const { api, lib } = session;
  const rec = new Recorder(s.id, s.group, s.title);
  rec.metric('profile', PROFILE);
  const items = unique(s.items(lib, session));
  if (items.length < (s.minItems ?? 1)) {
    skipRecorded(rec, `the library has ${items.length} matching item(s), the scenario needs ${s.minItems ?? 1}: build it (make proofs-library)`);
    return;
  }

  const imports = await session.ensureImported(items);
  const accepted = items.filter((i) => imports.get(i.id)!.image);
  for (const item of items) {
    const up = imports.get(item.id)!;
    if (!up.image) rec.check('the file was accepted', false, `${up.refused?.code}`, item.id);
    else if (up.complete === false) rec.check('the thumbnails and the AI score were made after the import', false, `no ${up.image.width === null ? 'size (thumbnail task)' : 'score'} after ${Math.round(up.settleMs / 1000)} s: a background task failed in the engine`, item.id);
  }
  const bytesIn = accepted.reduce((n, i) => n + i.bytes, 0);

  const batchId = await api.createBatch(`${s.id} ${s.title}`.slice(0, 200));
  const added = await api.addToBatch(batchId, accepted.map((i) => imports.get(i.id)!.image!.id));
  rec.check('every image was added to the batch', added.body.added === accepted.length, `${added.body.added} of ${accepted.length}`);

  const variants: Variant[] = typeof s.variants === 'function' ? await s.variants(session) : (s.variants ?? [{}]);
  const multiple = variants.length > 1;
  const runs: Run[] = [];
  const pairs: { label: string; before?: Buffer; after: Buffer }[] = [];
  const sheetMax = s.sheetMax ?? 12;
  let bytesOut = 0;
  let outputCount = 0;
  let jobSeconds = 0;

  for (const [vi, v] of variants.entries()) {
    const variant: Variant = { ...s, ...v, options: v.options ?? s.options, label: v.label };
    const label = variant.label ?? '';
    const tag = (name: string): string => (multiple && label ? `[${label}] ${name}` : name);
    let options: Json = variant.options ?? {};
    let body: Json = { batch_id: batchId };
    const presetWanted = variant.platformPreset ?? variant.presetName;
    if (presetWanted) {
      const list = variant.platformPreset ? await api.platformPresets() : await api.presets('all');
      const found = list.find((p) => p.name === presetWanted);
      if (!found) {
        rec.check(tag(`preset "${presetWanted}" exists`), false);
        continue;
      }
      body = { ...body, preset_id: (found as { preset_id?: string }).preset_id ?? found.id };
      options = { preset: presetWanted };
    } else {
      // An inline job needs both fields; a scenario that does not care gets JPEG at 90.
      options = { output_format: 'jpeg', quality: 90, ...options };
      body = { ...body, ...options };
    }
    if (!multiple) rec.record.options = options;

    const created = await api.createJob(body);
    if (!rec.check(tag('the job was accepted (201)'), created.status === 201, `${created.status} ${JSON.stringify(created.body).slice(0, 300)}`)) continue;
    rec.record.jobId ??= created.body.id;
    const started = Date.now();
    const job = await api.waitJob(created.body.id, { timeoutMs: s.timeoutMs ?? 15 * 60_000 });
    const jobMs = Date.now() - started;
    jobSeconds += jobMs / 1000;
    const expected = Array.isArray(variant.expectStatus) ? variant.expectStatus : [variant.expectStatus ?? 'completed'];
    rec.check(tag(`the job finished ${expected.join(' or ')}`), expected.includes(job.status), `${job.status}; ${job.failed_images} failed${job.error_summary?.length ? `: ${JSON.stringify(job.error_summary).slice(0, 300)}` : ''}`);

    const wantFormat = variant.format ?? (typeof options.output_format === 'string' ? (options.output_format as string) : undefined);
    const results: ItemResult[] = [];
    for (const [index, item] of accepted.entries()) {
      const imported = imports.get(item.id)!;
      const outputs = await api.outputsOf(imported.image!.id, job.id);
      outputCount += outputs.length;
      let srcCache: Promise<Inspected | null> | undefined;
      const r: ItemResult = {
        item,
        imported,
        image: imported.image!,
        outputs,
        output: outputs[0],
        m: {},
        src: () => (srcCache ??= lazySource(item)),
        srcBuf: () => fs.readFileSync(item.file),
        variant,
        job,
      };
      const failedByJob = (job.error_summary ?? []).some((e) => e.image_id === imported.image!.id);
      const expectPerImage = variant.outputsPerImage ?? 1;
      const countOk = failedByJob ? outputs.length === 0 : outputs.length === expectPerImage;
      rec.check(tag(failedByJob ? 'a failed image has no output' : `has ${expectPerImage} output${expectPerImage === 1 ? '' : 's'}`), countOk, `${outputs.length}`, item.id);
      if (outputs.length > 0 && countOk) {
        const file = await api.outputFile(imported.image!.id, outputs[0]!.id);
        if (rec.check(tag('the output downloads (200)'), file.status === 200, `${file.status}`, item.id)) {
          r.bytes = file.bytes;
          bytesOut += file.bytes.length;
          try {
            r.out = await inspect(file.bytes);
            await baselineChecks(variant, r, rec, wantFormat, options, tag);
            if (variant.verify) await variant.verify(r, rec, session);
          } catch (error) {
            rec.check(tag('the output could be inspected and verified'), false, error instanceof Error ? error.message.split('\n')[0] : String(error), item.id);
          }
          if (KEEP_OUTPUTS && r.out) {
            const ext = outputs[0]!.format === 'jpeg' ? 'jpg' : outputs[0]!.format;
            fs.writeFileSync(path.join(outputsDir(s.id, ...(multiple ? [slug(label || String(vi))] : [])), `${item.id}.${ext}`), file.bytes);
          }
          // Contact sheet pairs: one run's items, or (with several variants) the first item of each variant.
          const wantPair = multiple ? index === 0 && pairs.length < sheetMax && vi % Math.max(1, Math.ceil(variants.length / sheetMax)) === 0 : pairs.length < sheetMax && index % Math.max(1, Math.ceil(accepted.length / sheetMax)) === 0;
          if (wantPair) {
            let before: Buffer | undefined;
            try {
              before = proofModule.looksAt?.('source', item) ? undefined : fs.readFileSync(item.file);
              if (before) await sharp(before, { failOn: 'none' }).metadata();
            } catch {
              before = undefined;
            }
            pairs.push({ label: multiple ? `${label || vi}` : `${item.id} ${outputs[0]!.width}x${outputs[0]!.height}`, before, after: file.bytes });
          }
        }
      }
      delete r.bytes;
      results.push(r);
    }
    runs.push({ variant, label, job, jobMs, results });
  }

  rec.counts(accepted.length, outputCount, bytesIn, bytesOut);
  rec.metric('job seconds', jobSeconds);
  rec.metric('images per second', (accepted.length * Math.max(1, runs.length)) / Math.max(0.001, jobSeconds));
  rec.metric('bytes in (MB)', bytesIn / 1e6);
  rec.metric('bytes out (MB)', bytesOut / 1e6);
  if (bytesIn > 0 && bytesOut > 0 && !multiple) rec.metric('output / input size', bytesOut / bytesIn);
  if (multiple) rec.metric('jobs', runs.length);

  if (s.aggregate) {
    try {
      await s.aggregate(runs, rec, session);
    } catch (error) {
      rec.check('the aggregate measurements ran', false, error instanceof Error ? error.message.split('\n')[0] : String(error));
    }
  }
  if (pairs.length > 0) {
    try {
      const file = path.join(outputsDir('sheets'), `${s.id}.jpg`);
      await contactSheet(pairs, file);
      rec.sheet(file);
    } catch (error) {
      rec.note(`contact sheet not made: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  rec.finish();
}

/** The checks every scenario gets: the file is what the job said, the size follows the arithmetic, the same picture, no source metadata. */
async function baselineChecks(v: Variant, r: ItemResult, rec: Recorder, wantFormat: string | undefined, options: Json, tag: (name: string) => string): Promise<void> {
  const { item, output, out, bytes } = r;
  if (!output || !out || !bytes) return;
  const id = item.id;
  rec.check(tag('the file is as large as the API says'), bytes.length === output.file_size, `${bytes.length} vs ${output.file_size}`, id);
  rec.check(tag('the file is of the format the API says'), out.format === (SHARP_FORMAT[output.format] ?? output.format), `${out.format} vs ${output.format}`, id);
  if (wantFormat) rec.check(tag(`the output is ${wantFormat}`), output.format === wantFormat && out.format === (SHARP_FORMAT[wantFormat] ?? wantFormat), `${output.format}/${out.format}`, id);
  rec.check(tag('the pixel size is the size the API says'), out.width === output.width && out.height === output.height, `${out.width}x${out.height} vs ${output.width}x${output.height}`, id);
  if (out.format === 'jpeg') rec.check(tag('a JPEG has no alpha channel'), !out.hasAlpha, undefined, id);

  let expected: SizeTol | null = null;
  if (v.dims === null) expected = null;
  else if (v.dims) expected = await v.dims(r);
  else if (!proofModule.looksAt?.('source', item) && !('preset' in options)) {
    const upright = await uprightSize(r);
    if (upright) expected = expectedDims(upright, options);
  }
  if (expected) {
    const tolerant = expected.tol ?? 0;
    const ok = Math.abs(out.width - expected.width) <= tolerant && Math.abs(out.height - expected.height) <= tolerant;
    rec.check(tag(`the size is ${expected.width}x${expected.height}`), ok, `${out.width}x${out.height}`, id);
  }

  const preset = typeof options.preset === 'string' ? options.preset : '';
  const wide = typeof options.color_profile === 'string' && ['display_p3', 'adobe_rgb'].includes(options.color_profile);
  if (!proofModule.looksAt?.('metadata', item, options)) {
    rec.check(tag('the output has no EXIF block'), !out.exif.present, out.exif.present ? `${out.exif.make ?? ''} ${out.exif.model ?? ''}`.trim() : undefined, id);
    rec.check(tag('the output has no GPS position'), !out.exif.gps, undefined, id);
  }
  rec.check(tag('the output has no XMP or IPTC data'), !out.xmp && !out.iptc, `xmp=${out.xmp} iptc=${out.iptc}`, id);
  rec.check(tag('the output carries no text chunk, comment or extra application segment'), out.textKeys.length === 0, out.textKeys.join(', '), id);
  proofModule.baseline?.(out, (name, ok, detail) => rec.check(tag(name), ok, detail, id));
  if (!wide && !preset) rec.check(tag('an sRGB job writes no ICC profile'), !out.hasIcc, out.iccDescription, id);

  const similar = v.similar === undefined ? (changesFraming(options) ? false : 16) : v.similar;
  if (similar !== false) {
    // A resize, a tone change or a format change leaves the picture the same. Two measures, either of which is enough: the
    // difference hash (a few bits apart) and the SSIM of both at 128 px (a near-flat picture, such as a cut-out on a
    // transparent background, makes the hash unstable). An opaque output is compared with the source flattened on black,
    // which is what a JPEG's transparency becomes; one that keeps alpha, flattened on grey.
    const sourceBytes = r.srcBuf();
    // Only the question "can sharp read the source?" may fail quietly: anything that fails below is the check's own error and
    // is recorded by the caller.
    const decodable = await sharp(sourceBytes, { failOn: 'none' }).metadata().then(() => true, () => false);
    if (decodable) {
      const background = out.hasAlpha ? '#808080' : '#000000';
      const [a, b] = await Promise.all([dhash(sourceBytes, background), dhash(bytes, background)]);
      const distance = hamming(a, b);
      r.m.dhash = distance;
      let ok = distance <= similar;
      let detail = `hash distance ${distance}`;
      if (!ok) {
        const small = await loadRgb(bytes, 128, background);
        const reference = await loadRgbAt(sourceBytes, small.width, small.height, background);
        const similarity = ssim(small, reference);
        r.m.ssim128 = similarity;
        ok = similarity >= 0.8;
        detail += `, SSIM at 128 px ${similarity.toFixed(3)}`;
      }
      rec.check(tag(`the output is the source's picture (hash distance <= ${similar} of 64, or SSIM at 128 px >= 0.8)`), ok, detail, id);
    }
  }
  r.m.bytesOut = bytes.length;
  r.m.width = out.width;
  r.m.height = out.height;
}
