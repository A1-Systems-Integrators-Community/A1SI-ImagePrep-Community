// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { redirectConsole } from '../src/console.js';
import { DataDirError, ensurePrivate } from '../src/data-dir.js';
import { HandshakeError, parseHandshake, readHandshakeLine } from '../src/handshake.js';
import { MAX_SOCKET_PATH, privateAddress } from '../src/address.js';
import { acquireLock, LOCK_FILE, LockBusyError } from '../src/lock.js';
import { createStubApp } from './stub-app.js';
import { cleanup, LAUNCH, tempDir } from './helpers.js';

afterEach(cleanup);

describe('readHandshakeLine', () => {
  it('reads across chunks and drops what follows the newline', async () => {
    const stream = new PassThrough();
    const line = readHandshakeLine(stream);
    stream.write('{"a":');
    stream.write('1}\nrest');
    expect(await line).toBe('{"a":1}');
  });

  it('accepts a line of exactly 4096 bytes with its newline and refuses one byte more', async () => {
    const ok = new PassThrough();
    const first = readHandshakeLine(ok);
    ok.write(`${'x'.repeat(4095)}\n`);
    expect((await first).length).toBe(4095);
    const big = new PassThrough();
    const second = readHandshakeLine(big);
    big.write(`${'x'.repeat(4096)}\n`);
    await expect(second).rejects.toBeInstanceOf(HandshakeError);
  });

  it('refuses a stream that ends first', async () => {
    const stream = new PassThrough();
    const line = readHandshakeLine(stream);
    stream.end('{"a"');
    await expect(line).rejects.toThrow('not one complete line');
  });
});

describe('parseHandshake', () => {
  it('rejects values that are not objects, without quoting them', () => {
    for (const bad of ['[]', '1', 'null', '{']) {
      expect(() => parseHandshake(bad)).toThrow(HandshakeError);
    }
    try {
      parseHandshake(`{"launch_token": "${LAUNCH}`);
    } catch (error) {
      expect((error as Error).message).not.toContain(LAUNCH);
    }
  });
});

describe('ensurePrivate', () => {
  it('names a file, a foreign owner and open bits', () => {
    const dir = tempDir();
    const file = path.join(dir, 'f');
    writeFileSync(file, '');
    expect(() => ensurePrivate(file)).toThrow(DataDirError);
    expect(() => ensurePrivate(dir, 'linux', 0)).toThrow(/not owned|open to/);
    expect(() => ensurePrivate(dir, 'win32')).not.toThrow();
  });

  it('reports a parent that is not a folder, on every OS (Windows says ENOENT, POSIX ENOTDIR)', () => {
    const dir = tempDir();
    const file = path.join(dir, 'f');
    writeFileSync(file, '');
    expect(() => ensurePrivate(path.join(file, 'child'))).toThrow(DataDirError);
  });
});

describe('ensurePrivate permissions', () => {
  // POSIX permission bits do not exist on Windows (data-dir.ts skips the owner and mode checks there), so this variant
  // is POSIX only; running as root ignores the bits too.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports a parent folder it may not search',
    () => {
      const dir = tempDir();
      chmodSync(dir, 0o000);
      try {
        expect(() => ensurePrivate(path.join(dir, 'child'))).toThrow(DataDirError);
      } finally {
        chmodSync(dir, 0o700);
      }
    },
  );
});

describe('ensurePrivate making the folder', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports a folder it may not make (POSIX bits)',
    () => {
      const dir = tempDir();
      chmodSync(dir, 0o500);
      try {
        expect(() => ensurePrivate(path.join(dir, 'child'))).toThrow(/cannot be made/);
      } finally {
        chmodSync(dir, 0o700);
      }
    },
  );
});

describe('acquireLock', () => {
  it('is exclusive while it is held and free after release', () => {
    const file = path.join(tempDir(), LOCK_FILE);
    const release = acquireLock(file);
    expect(() => acquireLock(file)).toThrow(LockBusyError);
    release();
    release();
    acquireLock(file)();
  });

  it('is no lock because its file is there: what a crash or a power cut leaves means nothing', () => {
    const file = path.join(tempDir(), LOCK_FILE);
    writeFileSync(file, '');
    acquireLock(file)();
  });

  it('says what else is wrong as it is', () => {
    const file = path.join(tempDir(), 'missing', LOCK_FILE);
    expect(() => acquireLock(file)).toThrow();
    expect(() => acquireLock(file)).not.toThrow(LockBusyError);
  });
});

describe('privateAddress', () => {
  const posix = process.platform !== 'win32';

  it('is a new unguessable pipe on Windows', () => {
    const [a, b] = [privateAddress({}, 'win32'), privateAddress({}, 'win32')];
    expect(a.path).toMatch(/^\\\\\.\\pipe\\imageprep-[0-9a-f]{32}$/);
    expect(a.path).not.toBe(b.path);
    a.dispose();
  });

  it.runIf(posix)('is a socket in a folder of its own, short enough for the system', () => {
    const address = privateAddress({}, 'darwin');
    expect(statSync(path.dirname(address.path)).mode & 0o777).toBe(0o700);
    expect(Buffer.byteLength(address.path)).toBeLessThanOrEqual(MAX_SOCKET_PATH);
    address.dispose();
    expect(existsSync(path.dirname(address.path))).toBe(false);
  });

  it.runIf(posix)(
    'takes Linux’s runtime folder, and passes over one too long, gone or open to others',
    () => {
      // Its real place: macOS's /tmp is itself a link
      const runtime = realpathSync(mkdtempSync('/tmp/rt-'));
      const inRuntime = privateAddress({ XDG_RUNTIME_DIR: runtime }, 'linux');
      expect(inRuntime.path.startsWith(`${runtime}/`)).toBe(true);
      inRuntime.dispose();
      // where another account could move ours away and put its own there
      const open = mkdtempSync('/tmp/open-');
      chmodSync(open, 0o777);
      for (const bad of [`/tmp/${'x'.repeat(120)}`, '/no/such/folder', 'relative', open]) {
        const other = privateAddress({ XDG_RUNTIME_DIR: bad }, 'linux');
        expect(other.path.startsWith(bad)).toBe(false);
        other.dispose();
      }
      // nor in a private folder that is itself in such a one, nor by a link others could turn
      const inside = path.join(open, 'mine');
      mkdirSync(inside, { mode: 0o700 });
      const link = path.join(runtime, 'link');
      symlinkSync(inside, link);
      for (const bad of [inside, link]) {
        const other = privateAddress({ XDG_RUNTIME_DIR: bad }, 'linux');
        expect(other.path).not.toContain('/mine/');
        expect(other.path).not.toContain('/link/');
        other.dispose();
      }
      rmSync(runtime, { recursive: true });
      rmSync(open, { recursive: true });
    },
  );
});

describe('redirectConsole', () => {
  it('sends every method to the writer', () => {
    const lines: string[] = [];
    const target = { ...console };
    redirectConsole(target, (text) => lines.push(text));
    target.log('a', 1);
    target.error('b');
    target.warn('c');
    expect(lines).toEqual(['a 1\n', 'b\n', 'c\n']);
  });
});

describe('the stub app', () => {
  it('keeps the gate: Host, token and preflight', async () => {
    const app = createStubApp({
      launchToken: LAUNCH,
      mainToken: 'm',
      allowedOrigin: 'http://localhost:3004',
      host: '',
      dataDir: '/x',
      installDir: '/x/shared',
      secrets: { SECRET_KEY: '' },
      env: 'desktop',
      log: () => {},
    });
    const server = createServer(app.listener);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}`;
    // host '' never equals the real Host, so everything is refused
    expect(
      (await fetch(`${url}/health/`, { headers: { 'X-ImagePrep-Launch-Token': LAUNCH } })).status,
    ).toBe(403);
    await app.close();
    server.close();

    const real = createStubApp({
      launchToken: LAUNCH,
      mainToken: 'm',
      allowedOrigin: 'http://localhost:3004',
      host: `127.0.0.1:${port}`,
      dataDir: '/x',
      installDir: '/x/shared',
      secrets: { SECRET_KEY: '' },
      env: 'desktop',
      log: () => {},
    });
    const again = createServer(real.listener);
    await new Promise<void>((resolve) => again.listen(port, '127.0.0.1', resolve));
    const withToken = { headers: { 'X-ImagePrep-Launch-Token': LAUNCH } };
    expect((await fetch(`${url}/health/`, withToken)).status).toBe(200);
    expect((await fetch(`${url}/nope`, withToken)).status).toBe(404);
    expect((await fetch(`${url}/health/`)).status).toBe(403);
    expect(
      (await fetch(`${url}/health/`, { headers: { 'X-ImagePrep-Launch-Token': 'wrong' } })).status,
    ).toBe(403);
    const preflight = await fetch(`${url}/api/x`, { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:3004');
    again.close();
  });
});

describe('acquireLock between processes', () => {
  it('lets exactly one of several racing starters win, and is free the moment that one is killed', async () => {
    const { build } = await import('esbuild');
    const { spawn } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const dir = tempDir();
    const script = path.join(dir, 'race.mjs');
    await build({
      stdin: {
        contents: `import { acquireLock } from ${JSON.stringify(path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/lock.ts'))};
          try { acquireLock(process.argv[2]); console.log('got'); process.stdin.on('end', () => process.exit(0)); process.stdin.resume(); }
          catch { console.log('busy'); }`,
        resolveDir: dir,
        loader: 'ts',
      },
      outfile: script,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
    });
    const lock = path.join(dir, LOCK_FILE);
    const children = Array.from({ length: 8 }, () =>
      spawn(process.execPath, [script, lock], { stdio: ['pipe', 'pipe', 'inherit'] }),
    );
    const answers = await Promise.all(
      children.map(
        (child) =>
          new Promise<string>((resolve) => {
            let out = '';
            child.stdout.on('data', (d: Buffer) => {
              out += d.toString();
              if (out.includes('\n')) resolve(out.trim());
            });
          }),
      ),
    );
    expect(answers.filter((a) => a === 'got')).toHaveLength(1);
    const winner = children[answers.indexOf('got')]!;
    const gone = new Promise((resolve) => winner.on('exit', resolve));
    winner.kill('SIGKILL');
    await gone;
    acquireLock(lock)();
  });
});
