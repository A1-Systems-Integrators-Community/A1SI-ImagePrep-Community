// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The 50 MP whole-job gate: real jobs through the built sidecar, its queue, its time
// limits and its `pipeline` worker. macOS only (memory is read with `ps` and `footprint`).
//
//   make engine-node engine-build
//   .dev/node/bin/node engine/test/perf/job.mjs [--cases a,b] [--mp 50] [--json out.json] [--rss-limit-mib 2560]
//
// Each case starts a sidecar of its own (the development launcher, a throwaway data folder and token),
// uploads one synthetic photo, runs one job and samples every process below it: resident size every 100 ms and the
// kernel's lifetime peak of the physical footprint (`footprint`, which counts compressed and swapped pages, so memory
// pressure cannot hide a peak). The peak reported is the larger. Cold start is spawn to the first 200 of `/health/`;
// idle memory is the footprint of the sidecar just after that. Exit status 1 when a job does not complete or a worker
// passes the limit.

import { execFile, spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { moduleFiles } from './module-files.mjs';
import { makePhoto, sizeFor } from './photo.mjs';

const exec = promisify(execFile);
const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const megapixels = Number(opt('mp', '50'));
const limitMiB = Number(opt('rss-limit-mib', '2560'));
const port = Number(opt('port', '8021'));

const P3 = { color_profile: 'display_p3' };
/** name: [the job's options, whether the source has an alpha channel]. A module adds its own: `cases`, exported by
 *  `test/perf/cases.mjs` in its folder. */
const CASES = {
  jpeg: [{ output_format: 'jpeg', quality: 90 }],
  'jpeg-p3': [{ output_format: 'jpeg', quality: 90, ...P3 }],
  'png-p3': [{ output_format: 'png', quality: 90, ...P3 }],
  'webp-p3': [{ output_format: 'webp', quality: 90, ...P3 }],
  avif: [{ output_format: 'avif', quality: 90 }],
  'avif-p3': [{ output_format: 'avif', quality: 90, ...P3 }],
  'png-p3-alpha': [{ output_format: 'png', quality: 90, ...P3 }, true],
  'avif-p3-alpha': [{ output_format: 'avif', quality: 90, ...P3 }, true],
  'avif-p3-alpha-checked': [
    { output_format: 'avif', quality: 90, ...P3, quality_validation: true },
    true,
  ],
  'avif-p3-target': [
    {
      output_format: 'avif',
      quality: 95,
      optimize_file_size: true,
      optimize_target_bytes: 1_500_000,
      ...P3,
    },
  ],
};
for (const { exports } of await moduleFiles('cases.mjs')) Object.assign(CASES, exports.cases);

const [width, height] = sizeFor(megapixels);

async function source(alpha) {
  const photo = makePhoto(width, height);
  const raw = { raw: { width, height, channels: 3 } };
  if (!alpha) {
    const data = await sharp(Buffer.from(photo.data.buffer), { ...raw, limitInputPixels: false })
      .jpeg({ quality: 90 })
      .toBuffer();
    return { data, name: 'photo.jpg', type: 'image/jpeg' };
  }
  // noise-free (low bits cleared) so the PNG stays under the upload's size limit
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, o = 0; i < width * height; i++, o += 4) {
    rgba[o] = photo.data[i * 3] & 0xf0;
    rgba[o + 1] = photo.data[i * 3 + 1] & 0xf0;
    rgba[o + 2] = photo.data[i * 3 + 2] & 0xf0;
    rgba[o + 3] = i % width < width / 2 ? 255 : 160;
  }
  const data = await sharp(rgba, {
    raw: { width, height, channels: 4 },
    limitInputPixels: false,
  })
    .png({ compressionLevel: 6 })
    .toBuffer();
  return { data, name: 'photo.png', type: 'image/png' };
}

async function processes() {
  const { stdout } = await exec('ps', ['-axo', 'pid=,ppid=,rss='], { maxBuffer: 2 ** 24 });
  return stdout
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number));
}

async function footprintPeak(pid) {
  try {
    const { stdout } = await exec('/usr/bin/footprint', ['-f', 'bytes', '-p', String(pid)]);
    const peak = /phys_footprint_peak:\s*(\d+)/.exec(stdout);
    const now = /phys_footprint:\s*(\d+)/.exec(stdout);
    return { peak: Number(peak?.[1] ?? 0) / 2 ** 20, now: Number(now?.[1] ?? 0) / 2 ** 20 };
  } catch {
    return { peak: 0, now: 0 }; // the process ended
  }
}

/** Samples the sidecar and everything below it until `stop()`. */
function watch(root) {
  const peaks = new Map(); // pid -> {rss, footprint}
  let total = 0;
  let running = true;
  const note = (pid, key, value) => {
    const p = peaks.get(pid) ?? { rss: 0, footprint: 0 };
    p[key] = Math.max(p[key], value);
    peaks.set(pid, p);
  };
  const tree = async () => {
    const all = await processes();
    const mine = new Set([root]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [pid, ppid] of all)
        if (mine.has(ppid) && !mine.has(pid)) {
          mine.add(pid);
          grew = true;
        }
    }
    return all.filter(([pid]) => mine.has(pid));
  };
  const resident = (async () => {
    while (running) {
      let sum = 0;
      for (const [pid, , kib] of await tree()) {
        sum += kib / 1024;
        note(pid, 'rss', kib / 1024);
      }
      total = Math.max(total, sum);
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  const physical = (async () => {
    while (running) {
      for (const [pid] of await tree()) note(pid, 'footprint', (await footprintPeak(pid)).peak);
      await new Promise((r) => setTimeout(r, 250));
    }
  })();
  return async () => {
    running = false;
    await Promise.all([resident, physical]);
    const workers = [...peaks].filter(([pid]) => pid !== root).map(([, p]) => p);
    const host = peaks.get(root) ?? { rss: 0, footprint: 0 };
    const worst = (key) => Math.round(Math.max(0, ...workers.map((p) => p[key])));
    return {
      hostRss: Math.round(host.rss),
      hostFootprint: Math.round(host.footprint),
      workerRss: worst('rss'),
      workerFootprint: worst('footprint'),
      treeRss: Math.round(total),
    };
  };
}

async function runCase(name) {
  const [options, alpha] = CASES[name];
  const work = mkdtempSync(path.join(os.tmpdir(), 'imageprep-perf-'));
  const launch = randomBytes(32).toString('base64url');
  const tokenFile = path.join(work, 'token');
  writeFileSync(tokenFile, launch, { mode: 0o600 });
  const env = { IMAGEPREP_ENV: 'development', IMAGEPREP_LAUNCH_TOKEN_FILE: tokenFile };
  for (const key of ['HOME', 'TMPDIR']) if (process.env[key]) env[key] = process.env[key];
  const file = await source(Boolean(alpha));
  const startedAt = performance.now();
  const child = spawn(
    process.execPath,
    [
      path.join(engine, 'dist', 'sidecar-dev.mjs'),
      '--data-dir',
      path.join(work, 'data'),
      '--dev-test-port',
      String(port),
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  child.stdout.on('data', (c) => (output += c));
  child.stderr.on('data', (c) => (output += c));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  let token = '';
  const call = (method, url, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method,
          path: url,
          headers: {
            'X-ImagePrep-Launch-Token': launch,
            ...(token ? { Authorization: `Bearer ${token}`, 'X-Organization-Id': '1' } : {}),
            ...(body ? { 'Content-Length': body.length } : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try {
              json = JSON.parse(text);
            } catch {
              // not JSON
            }
            resolve({ status: res.statusCode, json, text });
          });
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  const json = (value) => [
    Buffer.from(JSON.stringify(value)),
    { 'Content-Type': 'application/json' },
  ];
  try {
    for (;;) {
      if (child.exitCode !== null) throw new Error(`the sidecar ended: ${output.slice(-500)}`);
      try {
        if ((await call('GET', '/health/')).status === 200) break;
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    const coldStartSeconds = Number(((performance.now() - startedAt) / 1000).toFixed(2));
    const idle = await footprintPeak(child.pid);
    const setup = await call(
      'POST',
      '/api/v1/local/setup/',
      ...json({ password_protected: false }),
    );
    token = setup.json.session.token;
    // Brought in by its path, as the shell does; the launcher's main token comes from the launch token (sidecar/src/run.ts)
    const picture = path.join(work, file.name);
    writeFileSync(picture, file.data);
    const main = createHmac('sha256', launch)
      .update('imageprep development main token')
      .digest('base64url');
    const [body, headers] = json({ paths: [picture] });
    const up = await call('POST', '/api/v1/images/import/', body, {
      ...headers,
      'X-ImagePrep-Main-Token': main,
    });
    const imageId = up.json?.results?.[0]?.id;
    if (!imageId) throw new Error(`import ${up.status}: ${up.text.slice(0, 300)}`);
    // the import's own thumbnail and score tasks must not overlap the measured job
    await new Promise((r) => setTimeout(r, 2000));
    for (;;) {
      const rows = await processes();
      if (!rows.some(([, ppid]) => ppid === child.pid)) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const stop = watch(child.pid);
    const began = performance.now();
    const created = await call(
      'POST',
      '/api/v1/jobs/',
      ...json({ image_ids: [imageId], ...options }),
    );
    if (created.status !== 201) throw new Error(`job ${created.status}: ${created.text}`);
    let job = created.json;
    while (['pending', 'running'].includes(job.status) && performance.now() - began < 900_000) {
      await new Promise((r) => setTimeout(r, 500));
      job = (await call('GET', `/api/v1/jobs/${created.json.id}/`)).json;
    }
    const seconds = Number(((performance.now() - began) / 1000).toFixed(1));
    const memory = await stop();
    return {
      case: name,
      status: job.status,
      error: job.error_summary?.[0]?.error ?? null,
      seconds,
      ...memory,
      coldStartSeconds,
      idleFootprint: Math.round(idle.now),
      log: output
        .split('\n')
        .filter((l) => /Task |limit|memory/i.test(l))
        .slice(-5),
    };
  } finally {
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 25_000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(work, { recursive: true, force: true });
  }
}

const wanted = opt('cases', '') ? opt('cases', '').split(',') : Object.keys(CASES);
const results = [];
for (const name of wanted) {
  if (!CASES[name]) throw new Error(`no case ${name}`);
  const swap = (await exec('sysctl', ['-n', 'vm.swapusage'])).stdout.trim();
  let result;
  try {
    result = await runCase(name);
  } catch (error) {
    result = { case: name, status: 'harness', error: String(error.message ?? error) };
  }
  results.push({ ...result, swap });
  console.log(JSON.stringify(results.at(-1)));
  if (opt('json', ''))
    writeFileSync(
      opt('json', ''),
      JSON.stringify({ width, height, node: process.version, results }, null, 1) + '\n',
    );
}
const failed = results.filter(
  (r) => r.status !== 'completed' || Math.max(r.workerRss, r.workerFootprint) > limitMiB,
);
console.log(failed.length ? `FAIL: ${failed.map((r) => r.case).join(', ')}` : 'OK');
process.exit(failed.length ? 1 : 0);
