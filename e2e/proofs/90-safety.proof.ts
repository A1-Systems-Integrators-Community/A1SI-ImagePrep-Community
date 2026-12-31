// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Hostile and broken input: files that are not what they say, over the limits, with hostile names, or carrying a
 * payload, and requests that do not hold the launch token. Each must be refused or made harmless, with a fixed error,
 * and the app must be working afterward.
 */
import * as fs from 'node:fs';
import { inspect } from './lib/inspect';
import { addedTo } from './lib/module';
import { lossless } from './lib/pick';
import { fmt as f2 } from './lib/recorder';
import { BASE, type ApiImage, type Json } from './lib/api';
import { customTest, scenarioTest } from './lib/scenario';


customTest('S01', 'Files that are not what they say, are damaged, or are over the limits are refused at import with a known code, a PNG named .jpg is taken in as the PNG it is, and the app carries on', 'quick', 15 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  const refused = lib.select({}).filter((i) => i.expect?.refused);
  if (refused.length < 6) {
    rec.skip(`needs the refused files (have ${refused.length}): make proofs-library`);
    return;
  }
  rec.record.inputs = refused.length;
  const rows: (string | number)[][] = [];
  for (const item of refused) {
    const { image, code } = await api.importFile(item.file, { apart: true });
    rec.check(`refused with ${item.expect!.refused!.join(' or ')}`, !image && item.expect!.refused!.includes(code), image ? 'imported' : code, item.id);
    rows.push([item.id, item.format, f2(item.bytes / 1e6, 2), image ? 'imported' : 'refused', code]);
    if (image) await api.deleteImage(image.id);
  }
  rec.table({ title: 'Refusals', columns: ['File', 'Format', 'MB', 'Result', 'Code'], rows });
  const renamed = lib.select({ idPrefix: 'edge-png-as-jpg' })[0];
  if (renamed) {
    // A file is judged by its bytes, never by the end of its name.
    const { image, code } = await api.importFile(renamed.file, { apart: true });
    if (rec.check('the PNG named .jpg is imported as a PNG', image?.content_type === 'image/png', image?.content_type ?? code, renamed.id)) {
      const job = await api.waitJob((await api.startJob({ image_ids: [image!.id], target_width: 300, output_format: 'jpeg', quality: 85 })).id);
      rec.check('and it processes', job.status === 'completed', job.status, renamed.id);
      await api.deleteImage(image!.id);
    }
  } else rec.note('the PNG named .jpg is not in the library: make proofs-library');
  const health = await api.raw('/health/');
  rec.check('the engine is healthy afterward', health.status === 200, `${health.status}`);
  const probe = lossless(lib, 1)[0];
  if (probe) {
    const after = await api.importFile(probe.file, { apart: true });
    rec.check('a normal import still works afterward', Boolean(after.image), after.code);
    if (after.image) await api.deleteImage(after.image.id);
  }
});

scenarioTest({
  id: 'S02',
  group: 'safety',
  title: 'Files at the edge of the limits are accepted and processed: a 45 MP photograph, extreme aspect ratios, a 16 px icon',
  needs: 'quick',
  items: (lib) => [...lib.select({ bucket: 'big-valid' }), ...lib.select({ idPrefix: 'edge-wide-' }), ...lib.select({ idPrefix: 'edge-tall-' }), ...lib.select({ idPrefix: 'edge-tiny-' })],
  timeoutMs: 20 * 60_000,
  options: { target_width: 1500, target_height: 1500, resize_mode: 'fit', output_format: 'webp', quality: 80 },
  similar: false,
});

scenarioTest({
  id: 'S03',
  group: 'safety',
  title: 'A 49 megapixel image (7000 x 7000) is accepted, and a job shrinks it without running out of memory',
  needs: 'full',
  items: (lib) => lib.select({ idPrefix: 'edge-max-' }),
  timeoutMs: 30 * 60_000,
  options: { target_width: 1600, target_height: 1600, resize_mode: 'fit', output_format: 'jpeg', quality: 85 },
  similar: false,
});

/** Names a disk can hold on every system or on some; the others, by renaming an image in the library. */
const DISK_NAMES = ['..\\..\\windows\\system32\\evil.png', 'invoice\u202Egnp.exe.png', 'tab\tand more.png', `${'long-'.repeat(50)}.png`, 'quote"and\r\nSet-Cookie: x=1.png', 'emoji \u{1F600} r\u00E9sum\u00E9 \u65E5\u672C\u8A9E.png', 'CON.png', '.hidden.png', '   spaces   .png'];
const TYPED_NAMES = ['../../../etc/passwd.png', '..\\..\\windows\\system32\\evil.png', 'tab\tand\u0000nul.png', `${'long-'.repeat(80)}.png`, 'quote"and\r\nSet-Cookie: x=1.png'];

customTest('S04', 'Hostile file names, on the disk and typed in the app: path tricks, control and direction-override characters, very long names and header injection are neutralized in the library, in downloads and in ZIPs', 'quick', 10 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  const item = lossless(lib, 1)[0];
  if (!item) {
    rec.skip('no lossless picture');
    return;
  }
  const bytes = fs.readFileSync(item.file);
  const show = (name: string): string => JSON.stringify(name.slice(0, 30));
  const batch = await api.createBatch('S04 names');
  const accepted: { name: string; id: string; shown: string }[] = [];
  let held = 0;
  for (const name of DISK_NAMES) {
    let taken;
    try {
      taken = await api.importBytes(bytes, name, { apart: true });
    } catch (error) {
      // Windows refuses to make most of these files, so none can be imported there.
      if (!['EINVAL', 'ENOENT', 'EILSEQ', 'ENAMETOOLONG', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      rec.note(`this system cannot hold a file named ${show(name)}`);
      continue;
    }
    held += 1;
    if (taken.image) accepted.push({ name, id: taken.image.id, shown: taken.image.filename });
    else rec.check(`a file named ${show(name)} is refused with a known code, not accepted as it is`, ['invalid_filename', 'invalid_path'].includes(taken.code), taken.code);
  }
  rec.check('the system could hold some of the names, so the check is not empty', held >= 3 && accepted.length >= 3, `${held} held, ${accepted.length} imported`);
  for (const a of accepted) rec.check('a name from the disk is stored without a path separator', !/[\\/]/.test(a.shown), show(a.shown));
  for (const name of TYPED_NAMES) {
    const { image } = await api.importBytes(bytes, 'typed.png', { apart: true });
    const reply = await api.call<ApiImage & Json>(`/api/v1/images/${image!.id}/`, { method: 'PATCH', json: { filename: name } });
    if (reply.status === 200) accepted.push({ name, id: image!.id, shown: reply.body.filename });
    else {
      const kept = (await api.image(image!.id)).body.filename;
      rec.check(`the name ${show(name)} typed in the app is refused (400) and not stored`, reply.status === 400 && kept === image!.filename, `${reply.status}, still ${show(kept)}`);
    }
  }
  rec.metric('names accepted', `${accepted.length} of ${held + TYPED_NAMES.length}`);
  for (const a of accepted) {
    rec.check('the stored name has no control or direction-override character', !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\u200b-\u200f]/.test(a.shown), show(a.shown));
    rec.check('the stored name is not longer than 255 characters', a.shown.length <= 255, `${a.shown.length}`);
  }
  if (accepted.length) {
    await api.addToBatch(batch, accepted.map((a) => a.id));
    const job = await api.waitJob((await api.startJob({ batch_id: batch, target_width: 300, target_height: 300, output_format: 'png' })).id);
    rec.check('they process', job.status === 'completed', job.status);
    for (const a of accepted) {
      const original = await api.raw(`/api/v1/images/${a.id}/download/`);
      await original.body?.cancel();
      const disposition = original.headers.get('content-disposition') ?? '';
      rec.check('the download header has no line break and no path', disposition !== '' && !/[\r\n]/.test(disposition) && !/filename=[^;]*(\.\.|\/|\\)/.test(disposition), disposition.slice(0, 100));
      rec.check('and the name sets no cookie', !original.headers.has('set-cookie'));
    }
    const zip = await api.batchZip(batch);
    const { readZip } = await import('./lib/zip');
    const entries = readZip(zip.bytes);
    rec.check('every ZIP entry name is a plain file name', entries.every((e) => !e.name.includes('..') && !/^[\\/]/.test(e.name) && !/[\u0000-\u001f]/.test(e.name)), entries.map((e) => e.name).slice(0, 3).join(' | '));
    rec.check('ZIP entry names are unique', new Set(entries.map((e) => e.name.toLowerCase())).size === entries.length);
  }
});

customTest('S05', 'The launch gate: no request is served without the launch token, from a foreign origin, or without a signed-in session', 'quick', 60_000, async (rec) => {
  const probe = async (path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> => {
    const res = await fetch(`${BASE}${path}`, { headers, redirect: 'error' });
    return { status: res.status, body: await res.text() };
  };
  for (const path of ['/health/', '/api/v1/images/', '/api/v1/user/me/', '/no/such/path/', '/api/v1/images/00000000-0000-0000-0000-000000000000/file/']) {
    const r = await probe(path);
    rec.check(`${path} without the token is refused (403, launch_refused)`, r.status === 403 && /launch_refused/.test(r.body), `${r.status} ${r.body.slice(0, 80)}`);
  }
  const wrong = await probe('/health/', { 'X-ImagePrep-Launch-Token': 'not-the-token-not-the-token-not-the-token' });
  rec.check('a wrong token is refused', wrong.status === 403, `${wrong.status}`);
  // The Origin and the Host are judged before the token, so each is proved with the REAL token in hand: a refusal then can only
  // be the Origin check or the Host check (without the token, "token missing" would give the same 403), with the same request
  // minus the bad header as the control, and the app's own Origin as the proof that the check is not refusing every Origin.
  const { Api } = await import('./lib/api');
  const bare = new Api();
  const control = await bare.gateProbe('/health/', { token: true });
  rec.check('the control: the real token and no Origin is served (200)', control.status === 200, `${control.status}`);
  const foreign = await bare.gateProbe('/health/', { token: true, origin: 'http://evil.example' });
  rec.check('a foreign Origin is refused although the token is right (403, launch_refused)', foreign.status === 403 && /launch_refused/.test(foreign.body), `${foreign.status} ${foreign.body.slice(0, 60)}`);
  const own = await bare.gateProbe('/health/', { token: true, origin: 'http://localhost:3004' });
  rec.check('the app\'s own Origin (the Vite dev server) is served with the token, so the refusal above is the Origin check', own.status === 200, `${own.status}`);
  const rebound = await bare.gateProbe('/health/', { token: true, host: 'evil.example' });
  rec.check('a foreign Host is refused although the token is right (403, launch_refused: DNS rebinding)', rebound.status === 403 && /launch_refused/.test(rebound.body), `${rebound.status} ${rebound.body.slice(0, 60)}`);
  const refusals = [wrong.body, foreign.body, rebound.body].join(' ');
  rec.check('a refusal reveals nothing about why beyond the code', !/token|expected|secret/i.test(refusals.replace(/launch_refused/g, '')), refusals.slice(0, 120));
  rec.check('no refusal contains the launch token', ![foreign, rebound].some((r) => r.leaked));
  // With the token but no session: the API itself still refuses.
  const noSession = await bare.call('/api/v1/images/');
  rec.check('with the token but no session, the API answers 401', noSession.status === 401, `${noSession.status}`);
});

customTest('S06', 'A JPEG with an archive appended is either refused or re-encoded clean: the payload never reaches an output', undefined, 10 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  const item = lib.select({ idPrefix: 'edge-jpeg-plus-zip' })[0];
  if (!item) {
    rec.skip('the polyglot file is not in the library');
    return;
  }
  const { image, code } = await api.importFile(item.file, { apart: true });
  rec.metric('import answer', image ? 'imported' : code);
  if (!image) {
    rec.check('refused with a known code', !['', 'import_failed'].includes(code), code);
    return;
  }
  await api.settled(image.id);
  const job = await api.waitJob((await api.startJob({ image_ids: [image.id], output_format: 'jpeg', quality: 90 })).id);
  rec.check('the job finishes', ['completed', 'failed', 'partial'].includes(job.status), job.status);
  const out = (await api.outputsOf(image.id, job.id))[0];
  if (out) {
    const file = await api.outputFile(image.id, out.id);
    const info = await inspect(file.bytes);
    rec.check('the output is a clean JPEG with none of the appended bytes', info.format === 'jpeg' && !file.bytes.includes(Buffer.from('504b0304', 'hex')) && !file.bytes.includes(Buffer.alloc(40, 0x41)), `${file.bytes.length} bytes`);
  } else rec.note('the image was accepted but made no output');
});

customTest('S07', 'Damaged files with a valid header: the app copes (refuses them, or fails the image with a fixed message) and carries on', 'quick', 15 * 60_000, async (rec, session) => {
  const { api, lib } = session;
  const damaged = [...lib.select({}).filter((i) => i.expect?.damaged), ...addedTo('S07', lib)];
  if (damaged.length === 0) {
    rec.skip('no damaged files in the library: make proofs-library');
    return;
  }
  rec.record.inputs = damaged.length;
  const rows: (string | number)[][] = [];
  for (const item of damaged) {
    const { image, code } = await api.importFile(item.file, { apart: true });
    if (!image) {
      // `import_failed` is the engine's word for a failure it did not expect.
      rec.check('refused at import with a known code', !['', 'import_failed'].includes(code), code, item.id);
      rows.push([item.id, 'refused', code, '', '']);
      continue;
    }
    // Accepted: the background tasks may fail, which must not hurt anything; then a job.
    await new Promise((r) => setTimeout(r, 4000));
    const stored = (await api.image(image.id)).body;
    const job = await api.waitJob((await api.startJob({ image_ids: [image.id], target_width: 600, target_height: 600, output_format: 'png', quality: 100 })).id, { timeoutMs: 5 * 60_000 });
    const out = (await api.outputsOf(image.id, job.id))[0];
    const error = (job.error_summary ?? [])[0]?.error ?? '';
    rec.check('the job ends in a clean state (completed, failed or partial)', ['completed', 'failed', 'partial'].includes(job.status), job.status, item.id);
    if (job.status !== 'completed') {
      rec.check('the failure is a fixed message with no path and no library text', error.length > 0 && !/[A-Za-z]:\\|\/home\/|\/tmp\/|at \w+ \(|node_modules|libvips|vips/i.test(error), error.slice(0, 160), item.id);
      rec.check('a failed image has no output', !out, undefined, item.id);
    } else {
      rec.note(`${item.id}: the decoder was tolerant: the job completed with what could be read`);
    }
    rows.push([item.id, 'imported', stored.width === null ? 'no thumbnail' : `${stored.width}x${stored.height}`, job.status, error.slice(0, 120)]);
  }
  rec.table({ title: 'Damaged files', columns: ['File', 'Import', 'After the tasks', 'Job', 'Message'], rows });
  const health = await api.raw('/health/');
  rec.check('the engine is healthy afterward', health.status === 200, `${health.status}`);
  const good = lossless(lib, 1)[0];
  if (good) {
    const probe = await session.importedImage(good);
    const j = await api.waitJob((await api.startJob({ image_ids: [probe.id], target_width: 200, output_format: 'webp', quality: 80 })).id);
    rec.check('a normal job still works afterward', j.status === 'completed', j.status);
  }
});
