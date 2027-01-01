// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The packaged engine starts and completes jobs. Run it on an INSTALLED
// package's engine folder (`<app>/Contents/Resources/engine`, `<install>/resources/engine`):
//
//   node tools/package-smoke.mjs <engine folder> [--fixtures <dir>] [--keep]
//
// 1. The packaged Node is the pinned one.
// 2. The sidecar starts as the shell starts it (packaged Node, `dist/sidecar.mjs --data-dir`, one handshake line on
//    stdin, the shell's environment list), prints READY, refuses a request with no token and a wrong Host, creates the
//    account, imports a picture (the parse worker), runs jobs through the API and the packaged `pipeline` worker (a JPEG
//    job with a watermark, a red-eye job with the YuNet model: the output's pixels are checked), and stops on stdin's end
//    with exit 0. No token or secret reaches its output.
// 3. The packaged Node runs jobs over the packaged files without the API (`package-smoke/jobs.mjs`): the natives, the parse
//    worker, an upscale (the Real-ESRGAN model); then each module's own (module-hooks.mjs, `smoke`).
// 4. Nothing was written into the package (no files appear after install): every file's hash equals what it was.
//
// The check bundles are copied into the package for the run and removed. Exit 0 only if everything passed.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { moduleHooks } from './module-hooks.mjs';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const log = (line) => console.log(line);
function check(name, ok, detail = '') {
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
}

/** relative path -> SHA-256 of every file under `dir` (a link is its own failure: the package holds none). */
export function treeHashes(dir) {
  const out = new Map();
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile())
        out.set(rel, createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
      else out.set(rel, `not-a-plain-file:${entry.isSymbolicLink() ? 'link' : 'other'}`);
    }
  };
  walk(dir);
  return out;
}

export function treeDifferences(before, after) {
  const changes = [];
  for (const [file, sum] of after) {
    if (!before.has(file)) changes.push(`new: ${file}`);
    else if (before.get(file) !== sum) changes.push(`changed: ${file}`);
  }
  for (const file of before.keys()) if (!after.has(file)) changes.push(`gone: ${file}`);
  return changes;
}

/** The shell's environment list for the sidecar (desktop/src/sidecar/command.ts). */
function shellEnv() {
  const inherited = [
    'HOME',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TMPDIR',
    'XDG_DATA_HOME',
    'XDG_RUNTIME_DIR',
    'SYSTEMROOT',
    'WINDIR',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
  ];
  const env = {};
  for (const [name, value] of Object.entries(process.env))
    if (inherited.includes(name.toUpperCase())) env[name] = value;
  if (process.platform === 'win32') {
    const root = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows';
    env.PATH = `${root}\\System32;${root}`;
  }
  return env;
}

function request(socketPath, { method = 'GET', url, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath, host: 'localhost', method, path: url, headers },
      (response) => {
        const chunks = [];
        response.on('data', (c) => chunks.push(c));
        response.on('end', () => {
          const raw = Buffer.concat(chunks);
          const text = raw.toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: response.statusCode, text, json, raw });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

const token = () => randomBytes(32).toString('base64url');

async function sidecar(engine, work, fixtures) {
  const node = path.join(engine, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
  const dataDir = path.join(work, 'data');
  const launch = token();
  const main = token();
  const secrets = { SECRET_KEY: token() };
  const child = spawn(node, [path.join(engine, 'dist', 'sidecar.mjs'), '--data-dir', dataDir], {
    env: shellEnv(),
    stdio: 'pipe',
    windowsHide: true,
  });
  let output = '';
  let socket = '';
  let buffered = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no READY within 60 s')), 60_000);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      buffered += chunk;
      const match = /^READY (\{.*\})$/m.exec(buffered);
      if (match) {
        socket = JSON.parse(match[1]).socket;
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`the sidecar ended (${code}) before READY: ${output.slice(-400)}`));
    });
  });
  const exited = new Promise((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal })),
  );
  child.stdin.write(
    `${JSON.stringify({
      launch_token: launch,
      main_token: main,
      allowed_origin: 'app://imageprep',
      install_dir: path.join(work, 'shared'),
      secrets,
    })}\n`,
  );
  try {
    await ready;
    check(
      'the sidecar prints READY on a private socket, not a port',
      /^(\/|\\\\\.\\pipe\\)/.test(socket),
    );
    const auth = { 'X-ImagePrep-Launch-Token': launch };
    const health = await request(socket, { url: '/health/', headers: auth });
    check('GET /health/ with the launch token', health.status === 200, `status ${health.status}`);
    const noToken = await request(socket, { url: '/health/' });
    check(
      'a request with no token is refused (launch_refused)',
      noToken.status === 403 && noToken.json?.code === 'launch_refused',
      `status ${noToken.status}`,
    );
    const wrongHost = await request(socket, {
      url: '/health/',
      headers: { ...auth, Host: 'example.com' },
    });
    check('a wrong Host is refused', wrongHost.status === 403, `status ${wrongHost.status}`);
    const setup = await request(socket, {
      method: 'POST',
      url: '/api/v1/local/setup/',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password_protected: false }),
    });
    check(
      'the account is created',
      setup.status === 201 && !!setup.json?.session?.token,
      `status ${setup.status}`,
    );
    const session = {
      ...auth,
      Authorization: `Bearer ${setup.json?.session?.token}`,
      'X-Organization-Id': '1',
    };
    /** Brings a fixture in as the shell does, by its path; what the route answered. */
    const bring = async (rel) => {
      const sent = await request(socket, {
        method: 'POST',
        url: '/api/v1/images/import/',
        headers: {
          ...session,
          'Content-Type': 'application/json',
          'X-ImagePrep-Main-Token': main,
        },
        body: JSON.stringify({ paths: [path.join(fixtures, rel)] }),
      });
      return { ...sent, result: sent.json?.results?.[0] };
    };
    const photo = await bring('test-photo.jpg');
    check(
      'a JPEG is imported (header probe in a worker)',
      photo.result?.status === 'ok',
      `status ${photo.status} ${photo.result?.status === 'ok' ? '' : photo.text.slice(0, 200)}`,
    );
    const list = await request(socket, { url: '/api/v1/images/', headers: session });
    check(
      'the library lists it',
      list.status === 200 && JSON.stringify(list.json).includes('test-photo'),
      `status ${list.status}`,
    );

    // Real jobs through the API and the packaged pipeline worker
    /** Runs one job; returns the output's bytes, or null after a failed check. */
    const apiJob = async (label, imageId, options) => {
      const created = await request(socket, {
        method: 'POST',
        url: '/api/v1/jobs/',
        headers: { ...session, 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_ids: [imageId], ...options }),
      });
      if (created.status !== 201) {
        check(label, false, `create ${created.status} ${created.text.slice(0, 200)}`);
        return null;
      }
      let job = created.json;
      const started = Date.now();
      while (['pending', 'running'].includes(job.status) && Date.now() - started < 60_000) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        job = (await request(socket, { url: `/api/v1/jobs/${created.json.id}/`, headers: session }))
          .json;
      }
      const done =
        job.status === 'completed' && job.completed_images === 1 && job.failed_images === 0;
      check(
        label,
        done,
        `${job.status}, ${job.completed_images} done, ${job.failed_images} failed, ${Date.now() - started} ms${done ? '' : ` ${JSON.stringify(job).slice(0, 400)} | ${output.slice(-600)}`}`,
      );
      if (!done) return null;
      const listed = await request(socket, {
        url: `/api/v1/images/${imageId}/outputs/`,
        headers: session,
      });
      const made = (listed.json?.results ?? listed.json ?? []).find((o) => o.job === job.id);
      if (!made?.file_url) {
        check(`${label}: has an output`, false, `status ${listed.status}`);
        return null;
      }
      const url = new URL(made.file_url, 'http://127.0.0.1');
      const file = await request(socket, { url: url.pathname + url.search, headers: session });
      check(`${label}: the output downloads`, file.status === 200, `status ${file.status}`);
      return file.status === 200 ? file.raw : null;
    };
    const pixels = (bytes) => sharp(bytes).raw().toBuffer({ resolveWithObject: true });

    const resize = { output_format: 'jpeg', quality: 85, target_width: 200 };
    const plain = await apiJob('job through the API: resize, JPEG', photo.result?.id, resize);
    const marked = await apiJob(
      'job through the API: resize, watermark (font, fontconfig)',
      photo.result?.id,
      {
        ...resize,
        watermark_text: 'ImagePrep',
        watermark_position: 'center',
        watermark_opacity: 1,
      },
    );
    if (plain && marked) {
      const [a, b] = [await pixels(plain), await pixels(marked)];
      let differing = 0;
      for (let i = 0; i < b.data.length; i++) if (b.data[i] !== a.data[i]) differing++;
      check(
        'the watermark is in the JPEG',
        marked.subarray(0, 2).toString('hex') === 'ffd8' && b.info.width === 200 && differing > 100,
        `width ${b.info.width}, ${differing} samples differ`,
      );
    }
    const face = (await bring('cv/face_redeye.png')).result?.id;
    const corrected = await apiJob('job through the API: red-eye removal (YuNet model)', face, {
      output_format: 'png',
      quality: 90,
      red_eye_removal: true,
    });
    if (corrected) {
      const before = await pixels(fs.readFileSync(path.join(fixtures, 'cv/face_redeye.png')));
      const after = await pixels(corrected);
      const redness = ({ data, info }, x, y) => {
        const i = (y * info.width + x) * info.channels;
        return data[i] / (data[i + 1] + data[i + 2] + 1e-6);
      };
      const pupils = [
        [232, 132],
        [265, 130],
      ].map(([x, y]) => [redness(before, x, y), redness(after, x, y)]);
      check(
        'both red pupils are corrected',
        pupils.every(([was, is]) => was > 2 && is < 0.6),
        JSON.stringify(pupils),
      );
    }
  } finally {
    child.stdin.end();
    const stopped = await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(() => resolve({ code: 'timeout' }), 25_000)),
    ]);
    if (stopped.code === 'timeout') child.kill('SIGKILL');
    check(
      'it stops when stdin ends, exit 0',
      stopped.code === 0,
      `exit ${stopped.code ?? stopped.signal}`,
    );
    const leaked = [launch, main, ...Object.values(secrets)].some((value) =>
      output.includes(value),
    );
    check('no token or secret in its output', !leaked);
  }
}

/** Runs a job file (`package-smoke/jobs.mjs`, or a module's) with the packaged Node. */
async function jobs(engine, work, fixtures, id, entry) {
  const name = `smoke-${id}.mjs`;
  const bundleDir = fs.mkdtempSync(path.join(work, 'bundle-'));
  const common = {
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['sharp', 'onnxruntime-node'],
    logLevel: 'warning',
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    absWorkingDir: ROOT,
  };
  await build({
    ...common,
    entryPoints: [entry],
    outfile: path.join(bundleDir, name),
  });
  const jobsFile = path.join(engine, 'dist', name);
  fs.copyFileSync(path.join(bundleDir, name), jobsFile);
  try {
    const node = path.join(engine, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
    const env = { ORT_DISABLE_TELEMETRY: '1' }; // the jobs load ONNX Runtime themselves too
    if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot ?? 'C:\\Windows';
    const run = spawnSync(
      node,
      [
        jobsFile,
        '--fixtures',
        fixtures,
        // a module's job reads its own conformance fixtures
        '--module-fixtures',
        path.join(path.dirname(entry), '..', 'conformance', 'fixtures'),
        '--work',
        path.join(work, 'jobs'),
      ],
      {
        env,
        encoding: 'utf8',
        timeout: 600_000,
        maxBuffer: 16 * 2 ** 20,
      },
    );
    for (const line of run.stdout.split('\n').filter((l) => l.startsWith('{'))) {
      const result = JSON.parse(line);
      check(
        `job: ${result.name}`,
        result.ok,
        `${result.ms} ms; ${typeof result.detail === 'string' ? result.detail : JSON.stringify(result.detail)}`,
      );
    }
    if (run.status !== 0 && !run.stdout.includes('"ok":false'))
      check('the jobs process ran', false, `exit ${run.status} ${run.stderr.slice(-400)}`);
  } finally {
    fs.rmSync(jobsFile, { force: true });
    fs.rmSync(`${jobsFile}.map`, { force: true });
  }
}

export async function main(argv) {
  const engine = path.resolve(argv.find((a) => !a.startsWith('--')) ?? '');
  const at = argv.indexOf('--fixtures');
  const fixtures = path.resolve(
    at >= 0 ? argv[at + 1] : path.join(ROOT, 'conformance', 'fixtures'),
  );
  if (!fs.existsSync(path.join(engine, 'dist', 'sidecar.mjs')))
    throw new Error(`${engine} is not an engine folder (no dist/sidecar.mjs)`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-smoke-'));
  const before = treeHashes(engine);
  try {
    const node = path.join(engine, 'node', process.platform === 'win32' ? 'node.exe' : 'node');
    const pinned = fs.readFileSync(path.join(ROOT, '..', '.node-version'), 'utf8').trim();
    const version = spawnSync(node, ['--version'], { encoding: 'utf8' }).stdout.trim();
    check('the packaged Node is the pinned one', version === `v${pinned}`, version);
    // The development engine's launcher (a port, an account reset) is no part of what ships
    const launcher = spawnSync(
      node,
      [
        path.join(engine, 'dist', 'sidecar.mjs'),
        '--data-dir',
        path.join(work, 'launcher'),
        '--dev-test-port',
        '8019',
      ],
      { env: { ...shellEnv(), IMAGEPREP_ENV: 'development' }, encoding: 'utf8', timeout: 60_000 },
    );
    check(
      'the engine has no development launcher',
      launcher.status === 64,
      `exit ${launcher.status}`,
    );
    const hooks = await moduleHooks();
    await sidecar(engine, work, fixtures);
    await jobs(engine, work, fixtures, 'engine', path.join(ROOT, 'tools/package-smoke/jobs.mjs'));
    for (const hook of hooks)
      if (hook.smoke) await jobs(engine, work, fixtures, hook.id, hook.smoke);
    const changes = treeDifferences(before, treeHashes(engine));
    check(
      'nothing was written into the package',
      changes.length === 0,
      changes.slice(0, 5).join('; '),
    );
  } finally {
    if (!argv.includes('--keep')) fs.rmSync(work, { recursive: true, force: true });
  }
  log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed');
  return failures.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
