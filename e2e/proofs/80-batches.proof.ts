// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Batches the way people use them: a handful of files with simple options, a handful with every common option at once,
 * thirty, a hundred and fifty, a batch with files that cannot be processed, a job canceled
 * part way, duplicates, folders and tags. Throughput and the order of the processing steps are recorded as evidence.
 */
import { createHash } from 'node:crypto';
import type { Json } from './lib/api';
import { lossless, mixed, phone, social } from './lib/pick';
import { fmt as f2 } from './lib/recorder';
import { customTest, scenarioTest, type JobScenario } from './lib/scenario';


const mean = (v: number[]): number => {
  const x = v.filter(Number.isFinite);
  return x.length ? x.reduce((a, b) => a + b, 0) / x.length : NaN;
};

/** The pipeline's documented order (docs/reference/processing.md, "Step order"). */
const ORDER = ['auto_orient', 'rotate_fixed', 'rotate_arbitrary', 'flip_horizontal', 'flip_vertical', 'deskew', 'crop', 'resize', 'upscale', 'circle_crop', 'border', 'aspect_ratio_pad', 'auto_levels', 'auto_contrast', 'auto_white_balance', 'brightness', 'contrast', 'exposure', 'gamma', 'shadows_highlights', 'tone_curve', 'color_temperature', 'tint', 'vibrance', 'saturation', 'histogram_equalization', 'denoise', 'unsharp_mask', 'clarity', 'dehaze', 'lens_ca_removal', 'lens_vignette_correction', 'lens_distortion_correction', 'purple_fringe_removal', 'despeckle', 'dust_scratch_removal', 'moire_removal', 'descreen', 'auto_trim', 'remove_color_cast', 'restore_faded', 'binarize', 'invert_negative', 'text_watermark', 'film_grain', 'red_eye_removal', 'deconvolution_sharpen', 'content_dewarp', 'set_dpi', 'quality_validation', 'format_conversion'];

/** The step names of one job in an image's history (`operation` of each row, in the order they ran). */
function historySteps(body: unknown, jobId?: string): string[] {
  const rows = Array.isArray(body) ? body : [];
  return (rows as { operation?: unknown; job_id?: unknown }[])
    .filter((row) => !jobId || row.job_id === jobId)
    .map((row) => row.operation)
    .filter((name): name is string => typeof name === 'string');
}

const stepRank = (name: string): number => ORDER.indexOf(name.startsWith('denoise_') ? 'denoise' : name);

/** The jobs whose step order has been checked (once each: it is the same for every image). */
const checkedOrder = new Set<string>();

const COMPLEX: Json = {
  target_width: 1080,
  target_height: 1350,
  resize_mode: 'fill',
  border_width: 12,
  border_color: '#ffffff',
  brightness: 8,
  contrast_adjust: 12,
  saturation_adjust: 10,
  denoise_method: 'bilateral',
  denoise_strength: 30,
  sharpen_amount: 80,
  sharpen_radius: 1.2,
  watermark_text: 'A1SI',
  watermark_position: 'bottom_right',
  watermark_opacity: 0.5,
  dpi: 144,
  output_format: 'jpeg',
  quality: 90,
  optimize_file_size: true,
  optimize_target_bytes: 450_000,
};

const scenarios: JobScenario[] = [
  {
    id: 'B01',
    group: 'batches',
    title: 'Small batch, simple options: eight files in every format become 1280-wide WebP',
    needs: 'quick',
    items: (lib) => mixed(lib, 8),
    options: { target_width: 1280, target_height: 1280, resize_mode: 'fit_down', output_format: 'webp', quality: 80 },
  },
  {
    id: 'B02',
    group: 'batches',
    title: 'Small batch, complex options: crop to 4:5, tone, color, denoise, sharpen, watermark, border, DPI and a 450 KB size target, together',
    needs: 'quick',
    items: (lib) => mixed(lib, 10),
    options: COMPLEX,
    similar: false,
    verify: async (r, rec, session) => {
      rec.check('the JPEG is under the 450 KB target, or the quality floor was reached', r.out!.bytes <= 450_000 || (r.output!.quality ?? 100) <= 30, `${r.out!.bytes} bytes, quality ${r.output!.quality}`, r.item.id);
      rec.check('the file says 144 dpi', Math.abs((r.out!.density ?? 0) - 144) <= 1, `${r.out!.density}`, r.item.id);
      if (!checkedOrder.has(r.job.id)) {
        checkedOrder.add(r.job.id);
        // The steps ran in the documented order, and every requested step ran.
        const steps = historySteps((await session.api.history(r.image.id)).body, r.job.id);
        const ranks = steps.map(stepRank).filter((x) => x >= 0);
        const ordered = ranks.every((v, i) => i === 0 || v >= ranks[i - 1]!);
        rec.check('the history lists the steps in the documented order', ordered && ranks.length >= 6, steps.join(' > '), r.item.id);
        for (const want of ['resize', 'border', 'brightness', 'contrast', 'saturation', 'denoise_bilateral', 'unsharp_mask', 'text_watermark', 'set_dpi', 'format_conversion']) rec.check(`the history has the ${want} step`, steps.includes(want), steps.join(', '), r.item.id);
      }
    },
  },
  {
    id: 'B03',
    group: 'batches',
    title: 'Medium batch: thirty files of every tier and format at 1600 px JPEG',
    items: (lib) => mixed(lib, 30),
    minItems: 20,
    options: { target_width: 1600, target_height: 1600, resize_mode: 'fit_down', output_format: 'jpeg', quality: 82 },
  },
  {
    id: 'B04',
    group: 'batches',
    title: 'Large batch, simple options: 150 files in one job (social media to professional, every format) to 1080 px WebP',
    items: (lib) => mixed(lib, 150),
    minItems: 40,
    timeoutMs: 40 * 60_000,
    options: { target_width: 1080, target_height: 1080, resize_mode: 'fit_down', output_format: 'webp', quality: 75 },
    sheetMax: 24,
    aggregate: (runs, rec) => {
      const run = runs[0]!;
      const sizes = run.results.map((r) => r.m.bytesOut ?? NaN).sort((a, b) => a - b);
      rec.table({ title: 'The 150-file batch', columns: ['Files', 'Seconds', 'Files per second', 'Smallest output (KB)', 'Median output (KB)', 'Largest output (KB)'], rows: [[run.results.length, f2(run.jobMs / 1000, 1), f2(run.results.length / (run.jobMs / 1000), 2), f2((sizes[0] ?? 0) / 1000, 0), f2((sizes[Math.floor(sizes.length / 2)] ?? 0) / 1000, 0), f2((sizes.at(-1) ?? 0) / 1000, 0)]] });
    },
  },
  {
    id: 'B10',
    group: 'batches',
    title: 'Every format in one batch: JPEG (baseline, progressive, CMYK, gray, Display P3), PNG (RGB, alpha, 16-bit, palette), WebP, AVIF and TIFF, all to JPEG',
    needs: 'quick',
    items: (lib) => [
      ...['jpeg-progressive', 'jpeg-444-q98', 'jpeg-gray', 'jpeg-cmyk', 'jpeg-p3', 'png-rgb', 'png-rgba', 'png-gray16', 'png-rgb16', 'png-palette', 'png-interlaced', 'webp-q50', 'webp-lossless', 'webp-alpha', 'avif-q50', 'avif-lossless', 'avif-alpha', 'tiff-lzw', 'tiff-deflate', 'tiff-none-16bit', 'tiff-cmyk', 'tiff-gray'].flatMap((v) => lib.select({ idPrefix: `fmt-${v}-`, limit: 1 })),
      ...lib.select({ bucket: ['tiff', 'webp', 'png'] }).slice(0, 4),
    ],
    minItems: 10,
    timeoutMs: 30 * 60_000,
    options: { target_width: 1200, target_height: 1200, resize_mode: 'fit_down', output_format: 'jpeg', quality: 88 },
    similar: 24,
    aggregate: (runs, rec) => {
      const byFormat = new Map<string, number>();
      for (const r of runs[0]!.results) byFormat.set(r.item.format, (byFormat.get(r.item.format) ?? 0) + 1);
      rec.table({ title: 'Formats in the batch', columns: ['Format', 'Files'], rows: [...byFormat].sort() });
      rec.check('all five formats (JPEG, PNG, WebP, AVIF and TIFF) went through one job', ['jpeg', 'png', 'webp', 'avif', 'tiff'].every((format) => byFormat.has(format)), [...byFormat.keys()].join(', '));
    },
  },
  {
    id: 'B06',
    group: 'batches',
    title: 'A batch where some files cannot be processed: the job is partial, the others complete, and the errors say why without leaking a path',
    needs: 'quick',
    // Thumbnails (320 px) enlarge in seconds; a 4032 px phone file would be 16128 px wide, past the 10,000 px limit.
    items: (lib) => [...lib.select({ idPrefix: 'social-thumb-', limit: 3 }), ...lib.select({ idPrefix: 'phone-iphone-p3-', limit: 2 })],
    minItems: 4,
    expectStatus: 'partial',
    options: { upscale_scale: 4, output_format: 'png' },
    timeoutMs: 20 * 60_000,
    similar: false,
    aggregate: (runs, rec) => {
      const { job, results } = runs[0]!;
      const failing = results.filter((r) => r.outputs.length === 0);
      const done = results.filter((r) => r.outputs.length === 1);
      rec.check('some images failed and some completed', failing.length > 0 && done.length > 0, `${failing.length} failed, ${done.length} done`);
      rec.check('the job counts them: failed + completed = total', job.failed_images + job.completed_images === job.total_images, `${job.failed_images} + ${job.completed_images} = ${job.total_images}`);
      const text = JSON.stringify(job.error_summary ?? []);
      rec.check('every failure is named with an image id and a message', (job.error_summary ?? []).length === job.failed_images && (job.error_summary ?? []).every((e) => e.image_id && e.error), text.slice(0, 200));
      rec.check('no error text holds a file path', !/[A-Za-z]:\\|\/home\/|\/Users\/|\/tmp\//.test(text), text.slice(0, 200));
      rec.table({ title: 'What failed and why', columns: ['Image', 'Source size', 'Error'], rows: (job.error_summary ?? []).map((e) => [results.find((r) => r.image.id === e.image_id)?.item.id ?? String(e.image_id), (() => { const r = results.find((x) => x.image.id === e.image_id); return `${r?.item.width}x${r?.item.height}`; })(), String(e.error)]) });
    },
  },
];

for (const s of scenarios) scenarioTest(s);

customTest('B07', 'Canceling a running job: it stops, the finished outputs stay, a second cancel is refused, and the job can then be deleted', undefined, 15 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  // Three thumbnails that finish in seconds, then lossless pictures that take minutes each on a CPU: the cancel lands mid-job.
  const items = [...lib.select({ idPrefix: 'social-thumb-', limit: 3 }), ...lossless(lib, 8)];
  if (items.length < 6) {
    rec.skip('too few lossless pictures');
    return;
  }
  const imports = await session.ensureImported(items);
  const ids = items.map((i) => imports.get(i.id)!.image!.id);
  const created = await api.createJob({ image_ids: ids, upscale_scale: 4, output_format: 'png' });
  rec.check('the job was accepted', created.status === 201, `${created.status}`);
  const jobId = created.body.id;
  // Let it run until at least one image is done, then cancel.
  const started = Date.now();
  let seen = 0;
  while (Date.now() - started < 90_000) {
    const j = (await api.job(jobId)).body;
    seen = j.completed_images;
    if (seen >= 1 || ['completed', 'failed'].includes(j.status)) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  const cancel = await api.cancelJob(jobId);
  rec.check('the cancel was accepted (200)', cancel.status === 200, `${cancel.status} ${JSON.stringify(cancel.body).slice(0, 120)}`);
  const final = await api.waitJob(jobId, { timeoutMs: 120_000 });
  rec.check('the job ends canceled (or had already completed)', final.status === 'canceled' || final.status === 'completed', final.status);
  rec.metric('images done before the cancel', seen);
  rec.metric('images done at the end', final.completed_images);
  let outputs = 0;
  for (const id of ids) outputs += (await api.outputsOf(id, jobId)).length;
  rec.check('the outputs of the finished images are still there', outputs >= Math.min(1, final.completed_images) && outputs === final.completed_images, `${outputs} outputs, ${final.completed_images} completed`);
  rec.check('fewer than all images were processed (it really stopped)', final.status !== 'canceled' || final.completed_images < ids.length, `${final.completed_images} of ${ids.length}`);
  const again = await api.cancelJob(jobId);
  rec.check('a second cancel is refused (400)', again.status === 400, `${again.status}`);
  const removed = await api.call(`/api/v1/jobs/${jobId}/`, { method: 'DELETE' });
  rec.check('the finished job can be deleted (204)', removed.status === 204, `${removed.status}`);
});

customTest('B08', 'A file imported again into another folder is kept as a separate image named as a duplicate; both process to the same pixels; deleting one leaves the other', undefined, 10 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  const item = lossless(lib, 1)[0];
  if (!item) {
    rec.skip('no lossless picture');
    return;
  }
  const first = await session.importedImage(item);
  const dup = (await session.ensureImported([item], { force: true })).get(item.id)!.image!;
  rec.check('the duplicate is a different image', dup.id !== first.id);
  rec.check('its name says it is a duplicate', /\(duplicate\)/i.test(dup.filename), dup.filename);
  const job = await api.waitJob((await api.startJob({ image_ids: [first.id, dup.id], target_width: 600, target_height: 600, output_format: 'png' })).id);
  rec.check('both process', job.status === 'completed' && job.completed_images === 2, `${job.status} ${job.completed_images}`);
  const [a, b] = await Promise.all([api.outputsOf(first.id, job.id), api.outputsOf(dup.id, job.id)]);
  const sha = async (imageId: string, outputId: string): Promise<string> => createHash('sha256').update((await api.outputFile(imageId, outputId)).bytes).digest('hex');
  rec.check('the two outputs are identical', (await sha(first.id, a[0]!.id)) === (await sha(dup.id, b[0]!.id)));
  const removed = await api.deleteImage(dup.id);
  rec.check('deleting the duplicate succeeds (204)', removed === 204, `${removed}`);
  const stillThere = await api.image(first.id);
  rec.check('the original is untouched', stillThere.status === 200 && stillThere.body.id === first.id, `${stillThere.status}`);
  const gone = await api.image(dup.id);
  rec.check('the deleted duplicate is gone from the library (404)', gone.status === 404, `${gone.status}`);
});

customTest('B09', 'Organizing: folders, tags, filters, bulk tag and move, batch duplicate, removing images from a batch, and the batch\'s run history', undefined, 10 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  const items = [...lossless(lib, 4), ...social(lib, 2)];
  if (items.length < 5) {
    rec.skip('too few images');
    return;
  }
  const imports = await session.ensureImported(items);
  const ids = items.map((i) => imports.get(i.id)!.image!.id);
  const folderA = await api.createFolder('B09 folder A');
  const folderB = await api.createFolder('B09 folder B');
  const tagRed = await api.createTag('b09-red', '#EF4444');
  const tagBlue = await api.createTag('b09-blue', '#3B82F6');
  const moved = await api.call('/api/v1/images/bulk-move/', { method: 'POST', json: { image_ids: ids.slice(0, 3), folder_id: folderA } });
  rec.check('three images moved into folder A', moved.status === 200, `${moved.status} ${JSON.stringify(moved.body).slice(0, 100)}`);
  await api.call('/api/v1/images/bulk-move/', { method: 'POST', json: { image_ids: ids.slice(3), folder_id: folderB } });
  const tagged = await api.call('/api/v1/images/bulk-tag/', { method: 'POST', json: { image_ids: ids.slice(0, 2), tag_ids: [tagRed] } });
  rec.check('two images tagged', tagged.status === 200, `${tagged.status}`);
  await api.call('/api/v1/images/bulk-tag/', { method: 'POST', json: { image_ids: ids.slice(1, 4), tag_ids: [tagBlue] } });
  const list = async (query: string): Promise<string[]> => {
    const out: string[] = [];
    let url: string | null = `/api/v1/images/?${query}&page_size=100`;
    while (url) {
      const r: { body: unknown } = await api.call(url);
      const body = r.body as { results?: { id: string }[]; next?: string | null } | { id: string }[];
      out.push(...(Array.isArray(body) ? body : (body.results ?? [])).map((x) => x.id));
      const next: string | null = Array.isArray(body) ? null : (body.next ?? null);
      url = next ? `${new URL(next).pathname}${new URL(next).search}` : null;
    }
    return out;
  };
  const inA = await list(`folder=${folderA}`);
  rec.check('filtering by folder A finds exactly its three images', inA.length === 3 && ids.slice(0, 3).every((id) => inA.includes(id)), `${inA.length}`);
  const red = await list(`tags=${tagRed}`);
  rec.check('filtering by the red tag finds its two images', red.length === 2 && ids.slice(0, 2).every((id) => red.includes(id)), `${red.length}`);
  const blue = await list(`tags=${tagBlue}`);
  rec.check('filtering by the blue tag finds its three images', blue.length === 3, `${blue.length}`);
  const search = await list(`search=${encodeURIComponent(items[0]!.id.slice(0, 6))}`);
  rec.check('searching by file name finds the image', search.includes(ids[0]!), `${search.length} found`);
  const scored = await list('ai_score_min=0&ai_score_max=1');
  rec.check('filtering by AI score returns scored images', scored.length >= ids.length, `${scored.length}`);
  // Batches
  const batch = await api.createBatch('B09 batch');
  await api.addToBatch(batch, ids);
  const job = await api.waitJob((await api.startJob({ batch_id: batch, target_width: 400, target_height: 400, output_format: 'webp' })).id);
  rec.check('the batch processes', job.status === 'completed' && job.completed_images === ids.length, `${job.status} ${job.completed_images}/${ids.length}`);
  const copy = await api.call<{ id: string; image_count: number }>(`/api/v1/batches/${batch}/duplicate/`, { method: 'POST', json: { name: 'B09 batch copy' } });
  rec.check('the batch duplicates with its images', [200, 201].includes(copy.status) && copy.body.image_count === ids.length, `${copy.status} ${copy.body.image_count}`);
  const removeTwo = await api.call(`/api/v1/batches/${batch}/images/`, { method: 'DELETE', json: { image_ids: ids.slice(0, 2) } });
  rec.check('two images are removed from the batch', [200, 204].includes(removeTwo.status), `${removeTwo.status}`);
  const detail = await api.call<{ image_count: number }>(`/api/v1/batches/${batch}/`);
  rec.check('the batch now holds the rest', detail.body.image_count === ids.length - 2, `${detail.body.image_count}`);
  const copyDetail = await api.call<{ image_count: number }>(`/api/v1/batches/${copy.body.id}/`);
  rec.check('the copy was not changed by that', copyDetail.body.image_count === ids.length, `${copyDetail.body.image_count}`);
  const runs = await api.call<unknown[]>(`/api/v1/batches/${batch}/runs/`);
  rec.check('the batch lists its processing runs', runs.status === 200 && JSON.stringify(runs.body).includes(job.id), `${runs.status}`);
  const estimate = await api.call<Json>('/api/v1/jobs/estimate/?width=1000&height=800&scale=2');
  rec.check('the upscale estimate answers with a time', estimate.status === 200, `${estimate.status} ${JSON.stringify(estimate.body).slice(0, 120)}`);
});

