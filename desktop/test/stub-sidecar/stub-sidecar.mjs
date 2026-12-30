// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A stand-in for the Node engine's sidecar (engine/packages/sidecar), for the shell's tests: the handshake, and the
// routes the shell's main process calls (recorded, for `/__calls`).
//
// It reads one JSON line from stdin, listens on a socket of its own (a pipe on Windows), prints `READY {"socket": ...}` and
// exits when stdin ends. `/` says whether the launch token arrived. The first argument picks a misbehaviour, and
// `/api/__crash` and `/api/__freeze` cause one. Node built-ins only.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const mode = process.argv[2] ?? 'ok';

const line = await new Promise((resolve) => {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    const end = buffer.indexOf('\n');
    if (end >= 0) resolve(buffer.slice(0, end));
  });
});
const handshake = JSON.parse(line);

if (mode === 'silent') await new Promise((resolve) => setTimeout(resolve, 60_000));
if (mode === 'exit-before-ready') process.exit(3);
// a database the engine cannot start on
if (mode === 'database-damaged') process.exit(6);
if (mode === 'bad-ready') {
  process.stdout.write('READY {"socket": "not/absolute"}\n');
  await new Promise((resolve) => setTimeout(resolve, 60_000));
}
// a start that takes its time over the library, longer than it may say nothing otherwise
if (mode === 'slow-check') {
  process.stdout.write('STARTING {"step":"checking"}\n');
  await new Promise((resolve) => setTimeout(resolve, 900));
}
if (mode === 'leak') {
  const given = [handshake.launch_token, handshake.main_token];
  process.stderr.write(
    `debug ${[...given, ...Object.values(handshake.secrets ?? {})].join(' ')}\n`,
  );
}
if (mode === 'report') {
  // What the process was given: never the values themselves.
  const secrets = Object.values(handshake.secrets ?? {});
  const report = {
    keys: Object.keys(handshake).sort(),
    allowed_origin: handshake.allowed_origin,
    install_dir: handshake.install_dir,
    path: process.env.PATH ?? null,
    secret_names: Object.keys(handshake.secrets ?? {}).sort(),
    secret_lengths: secrets.map((s) => s.length),
    token_lengths: [handshake.launch_token.length, handshake.main_token.length],
    in_argv: process.argv.some((a) =>
      [handshake.launch_token, ...secrets].some((v) => a.includes(v)),
    ),
    in_env:
      JSON.stringify(process.env).includes(handshake.launch_token) ||
      secrets.some((v) => JSON.stringify(process.env).includes(v)),
    env: Object.keys(process.env).sort(),
    exec_argv: process.execArgv,
    cwd: process.cwd(),
  };
  process.stderr.write(`report ${JSON.stringify(report)}\n`);
}

const calls = [];
// What `GET library/busy/` answers; `/__busy/1` and `/__busy/0` set it.
let busy = false;

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': handshake.allowed_origin,
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/** The path routes: they need the main token beside the launch token. */
function post(req, res, body) {
  const main = req.headers['x-imageprep-main-token'];
  const launchOk = req.headers['x-imageprep-launch-token'] === handshake.launch_token;
  const mainOk = main === handshake.main_token;
  calls.push({
    path: req.url,
    launch_ok: launchOk,
    main_ok: mainOk,
    main_sent: main !== undefined,
    bearer: req.headers.authorization,
    org: req.headers['x-organization-id'],
    body,
  });
  if (!launchOk) return json(res, 403, { code: 'launch_refused' });
  if (!mainOk) return json(res, 403, { code: 'main_process_only' });
  if (/^\/api\/v1\/library\/transfers\/[0-9a-f-]{36}\/cancel\/$/.test(req.url)) {
    res.writeHead(204);
    return res.end();
  }
  const name = String(body.path ?? '')
    .split(/[\\/]/)
    .pop();
  if (req.url === '/api/v1/images/import-folder/') {
    const answer = () =>
      json(res, 200, {
        found: 2,
        imported: 1,
        duplicates: 0,
        refused: [{ name: 'bad.png', code: 'invalid_image' }],
        refused_total: 1,
        skipped: { symlink: 1 },
        stopped: null,
      });
    // While it is busy, slow enough for a page to go meanwhile
    if (busy) setTimeout(answer, 3000);
    else answer();
    return;
  }
  if (req.url === '/api/v1/images/import/') {
    const results = body.paths.map((file, index) => {
      const base = file.split(/[\\/]/).pop();
      return base.startsWith('bad')
        ? { index, status: 'refused', code: 'unsupported_type' }
        : { index, status: 'ok', id: 'x', duplicate: base.startsWith('dup') };
    });
    return json(res, 200, { results });
  }
  if (req.url === '/api/v1/library/export/') {
    if (name === 'exists.imageprep')
      return json(res, 409, { detail: '/secret/path', code: 'exists' });
    return json(res, 200, { counts: { images: 3 }, bytes: 99, missing_files: 1 });
  }
  if (req.url === '/api/v1/library/import/') {
    return json(res, 200, {
      counts: { images: 3 },
      duplicates: 1,
      skipped: { invalid_image: 2 },
    });
  }
  if (req.url === '/api/v1/library/restore/') return json(res, 200, { restored: true });
  // An import that a module adds (`src/modules.ts`)
  if (/^\/api\/v1\/[a-z]+\/import\/$/.test(req.url)) return json(res, 201, { id: 'x-1' });
  return json(res, 404, {});
}

let frozen = mode === 'no-answer';

const server = http.createServer((req, res) => {
  if (req.url === '/api/__crash') process.exit(1);
  if (req.url === '/api/__freeze') {
    frozen = true;
    return json(res, 200, {});
  }
  if (frozen) return; // takes the request and never answers
  const ok = req.headers['x-imageprep-launch-token'] === handshake.launch_token;
  if (req.method === 'POST') {
    let text = '';
    req.on('data', (chunk) => (text += chunk));
    req.on('end', () => post(req, res, JSON.parse(text || '{}')));
    return;
  }
  if (req.url === '/__calls') return json(res, 200, calls);
  if (req.url === '/__busy/1' || req.url === '/__busy/0') {
    busy = req.url.endsWith('1');
    return json(res, 200, {});
  }
  if (req.url === '/api/v1/library/busy/') {
    if (!ok || req.headers['x-imageprep-main-token'] !== handshake.main_token) {
      return json(res, 403, {});
    }
    return json(res, 200, { busy, progress: busy ? 0.5 : null });
  }
  if (req.url === '/api/v1/images/i-1/download/') {
    // A chunked attachment of 8 MiB, for the download the main process streams to disk.
    calls.push({
      path: req.url,
      download: true,
      main_sent: req.headers['x-imageprep-main-token'] !== undefined,
    });
    if (!ok) return json(res, 403, {});
    res.writeHead(200, { 'Content-Disposition': 'attachment; filename="big.bin"' });
    for (let i = 0; i < 8; i += 1) res.write(Buffer.alloc(1024 * 1024, i));
    res.end();
    return;
  }
  if (req.url === '/api/image') {
    // A 1x1 PNG, only for a request that carries the launch token.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAfbLI3wAAAABJRU5ErkJggg==',
      'base64',
    );
    res.writeHead(ok ? 200 : 403, {
      'Content-Type': 'image/png',
      'Content-Length': ok ? png.length : 0,
    });
    res.end(ok ? png : undefined);
    return;
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': handshake.allowed_origin,
      'Access-Control-Allow-Headers': '*',
    });
    res.end();
    return;
  }
  const body = JSON.stringify({ token_matches: ok });
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': handshake.allowed_origin,
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
});
const folder = process.platform === 'win32' ? null : mkdtempSync(path.join(tmpdir(), 'ip-stub-'));
if (folder) process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
const socket = folder
  ? path.join(folder, 'engine')
  : `\\\\.\\pipe\\imageprep-${randomBytes(16).toString('hex')}`;
await new Promise((resolve) => server.listen(socket, resolve));
process.stdout.write(`READY ${JSON.stringify({ socket })}\n`);

if (mode === 'crash-after-ready') {
  await new Promise((resolve) => setTimeout(resolve, 200));
  process.exit(1);
}
if (mode === 'ignore-eof') await new Promise((resolve) => setTimeout(resolve, 60_000));
// Its end means the shell is gone.
process.stdin.on('end', () => process.exit(0));
process.stdin.resume();
