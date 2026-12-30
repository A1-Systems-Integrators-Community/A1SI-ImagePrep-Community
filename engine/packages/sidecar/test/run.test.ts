// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import {
  chmodSync,
  existsSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { developmentMainToken as kitMainToken } from '@imageprep/testkit';
import { EXIT, parseArgs, run, type AppFactory } from '../src/index.js';
import { acquireLock, LOCK_FILE } from '../src/lock.js';
import {
  developmentLauncher,
  developmentMainToken,
  developmentRoutes,
} from '../src/dev/launcher.js';
import { createStubApp } from './stub-app.js';
import {
  cleanup,
  handshakeLine,
  harness,
  LAUNCH,
  MAIN,
  ask,
  isReady,
  readyAt,
  tempDir,
  until,
} from './helpers.js';
import { limit } from '../../../test/machine.mjs';

afterEach(cleanup);

async function started(
  over: Parameters<typeof harness>[0] = {},
  dir = tempDir(),
  line = handshakeLine(),
) {
  const h = harness(over);
  const done = run(['--data-dir', dir], h.deps);
  h.stdin.write(line);
  await until(() => isReady(h.out));
  return { ...h, dir, done, socket: readyAt(h.out).socket! };
}

describe('run', () => {
  it('says it is starting, then READY with its private socket, and stops on stdin EOF', async () => {
    const s = await started();
    expect(s.out).toEqual([
      'STARTING {"step":"opening"}\n',
      `READY ${JSON.stringify({ socket: s.socket })}\n`,
    ]);
    if (process.platform === 'win32')
      expect(s.socket).toMatch(/^\\\\\.\\pipe\\imageprep-[0-9a-f]{32}$/);
    else expect(statSync(path.dirname(s.socket)).mode & 0o777).toBe(0o700);
    expect((await ask(s.socket, '/health/', {})).status).toBe(403);
    const ok = await ask(s.socket, '/health/');
    expect(ok).toEqual({ status: 200, text: '{"status":"ok"}' });
    expect(() => acquireLock(path.join(s.dir, LOCK_FILE))).toThrow();
    s.stdin.end();
    expect(await s.done).toBe(EXIT.stopped);
    acquireLock(path.join(s.dir, LOCK_FILE))();
    if (process.platform !== 'win32') expect(existsSync(path.dirname(s.socket))).toBe(false);
    expect(s.logs.join('\n')).not.toContain(LAUNCH);
  });

  it("A-28: a request line past 16 KiB is Node's bare 431, before the app sees it", async () => {
    const s = await started();
    const get = (size: number) => ask(s.socket, `/health/?q=${'y'.repeat(size)}`);
    expect((await get(8000)).status).toBe(200);
    expect(await get(20_000)).toEqual({ status: 431, text: '' });
    s.signals.emit('SIGTERM');
    await s.done;
  });

  it.each(['SIGTERM', 'SIGINT'])('stops on %s', async (name) => {
    const s = await started();
    s.signals.emit(name);
    expect(await s.done).toBe(EXIT.stopped);
  });

  it('refuses a second sidecar on the data folder (exit 4)', async () => {
    const dir = tempDir();
    const release = acquireLock(path.join(dir, LOCK_FILE));
    const h = harness({ lockWaitMs: limit(300) });
    const done = run(['--data-dir', dir], h.deps);
    h.stdin.write(handshakeLine());
    expect(await done).toBe(EXIT.inUse);
    expect(h.out.at(-1)).toBe('STARTING {"step":"waiting"}\n');
    release();
  });

  it('waits for a sidecar that is on its way out', async () => {
    const dir = tempDir();
    const release = acquireLock(path.join(dir, LOCK_FILE));
    const h = harness();
    const done = run(['--data-dir', dir], h.deps);
    h.stdin.write(handshakeLine());
    await until(() => h.out.some((line) => line.includes('waiting')));
    release();
    await until(() => isReady(h.out));
    h.signals.emit('SIGTERM');
    expect(await done).toBe(EXIT.stopped);
  });

  it('a stop while it waits is a clean one', async () => {
    const dir = tempDir();
    const release = acquireLock(path.join(dir, LOCK_FILE));
    const h = harness();
    const done = run(['--data-dir', dir], h.deps);
    h.stdin.write(handshakeLine());
    await until(() => h.out.some((line) => line.includes('waiting')));
    h.stdin.end();
    expect(await done).toBe(EXIT.stopped);
    release();
  });

  it.skipIf(process.platform === 'win32')(
    'ends when its socket is cleared away under it, so that the shell starts another',
    async () => {
      const s = await started({ refreshMs: 20 });
      const folder = path.dirname(s.socket);
      utimesSync(folder, 1, 1);
      await until(() => statSync(folder).mtimeMs > 1_000_000);
      rmSync(folder, { recursive: true });
      expect(await s.done).toBe(EXIT.died);
    },
  );

  it('hands on that it takes the place of an engine that ended', async () => {
    for (const resumed of [undefined, true]) {
      const h = harness();
      let told: boolean | undefined;
      h.deps.createApp = (config) => {
        told = config.resumed;
        return createStubApp(config);
      };
      const done = run(['--data-dir', tempDir()], h.deps);
      h.stdin.write(handshakeLine(resumed === undefined ? {} : { resumed }));
      await until(() => isReady(h.out));
      expect(told).toBe(resumed === true);
      h.stdin.end();
      await done;
    }
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a data folder open to others (exit 5)',
    async () => {
      const dir = tempDir();
      chmodSync(dir, 0o755);
      const h = harness();
      const done = run(['--data-dir', dir], h.deps);
      h.stdin.write(handshakeLine());
      expect(await done).toBe(EXIT.dataDir);
    },
  );

  it('refuses a data folder that is a link (exit 5)', async () => {
    const real = tempDir();
    const link = path.join(tempDir(), 'link');
    symlinkSync(real, link, 'junction');
    const h = harness();
    const done = run(['--data-dir', link], h.deps);
    h.stdin.write(handshakeLine());
    expect(await done).toBe(EXIT.dataDir);
  });

  it('hands the app the profile’s folder and the one all profiles share, and makes only the first', async () => {
    const shared = path.join(tempDir(), 'shared');
    const seen: string[] = [];
    for (const dir of [tempDir(), tempDir()]) {
      const createApp: AppFactory = (config) => {
        seen.push(config.dataDir, config.installDir);
        return createStubApp(config);
      };
      const s = await started({ createApp }, dir, handshakeLine({ install_dir: shared }));
      expect(seen.splice(0)).toEqual([dir, shared]);
      s.stdin.end();
      await s.done;
    }
    expect(existsSync(shared)).toBe(false);
  });

  it('creates a missing data folder private', async () => {
    const dir = path.join(tempDir(), 'a', 'b');
    const s = await started({}, dir);
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o077).toBe(0);
    }
    s.stdin.end();
    await s.done;
  });

  it.each([
    ['not JSON', 'nope\n'],
    ['an extra field', handshakeLine({ extra: 1 })],
    ['a short token', handshakeLine({ launch_token: 'short' })],
    ['equal tokens', handshakeLine({ main_token: LAUNCH })],
    ['a bad origin', handshakeLine({ allowed_origin: 'nope' })],
    ['no install folder', handshakeLine({ install_dir: undefined })],
    ['a relative install folder', handshakeLine({ install_dir: 'shared' })],
    ['an install folder that is no path', handshakeLine({ install_dir: '/a\0b' })],
    ['a resumed that is no boolean', handshakeLine({ resumed: 'yes' })],
    ['no newline', `${handshakeLine().trim()}`],
    ['over 4 KiB', handshakeLine({ pad: 'x'.repeat(5000) })],
  ])('refuses a handshake that is %s (exit 2)', async (_name, line) => {
    const h = harness();
    const done = run(['--data-dir', tempDir()], h.deps);
    h.stdin.write(line);
    if (_name === 'no newline') h.stdin.end();
    expect(await done).toBe(EXIT.handshake);
    expect(h.out).toEqual([]);
    expect(h.logs.join('\n')).not.toContain(LAUNCH);
  });

  it('refuses a handshake that never arrives', async () => {
    const h = harness({ handshakeTimeoutMs: 20 });
    expect(await run(['--data-dir', tempDir()], h.deps)).toBe(EXIT.handshake);
  });

  it.each([
    ['no secrets', { secrets: undefined }],
    ['a missing secret', { secrets: {} }],
    ['a short secret', { secrets: { SECRET_KEY: 'x' } }],
    ['an extra secret', { secrets: { SECRET_KEY: 's'.repeat(64), OTHER: 's'.repeat(64) } }],
    ['an array', { secrets: [] }],
  ])('refuses %s (exit 3)', async (_name, over) => {
    const h = harness();
    const done = run(['--data-dir', tempDir()], h.deps);
    h.stdin.write(handshakeLine(over));
    expect(await done).toBe(EXIT.secrets);
    expect(h.logs.join('\n')).not.toContain('sssssss');
  });

  it('exits 64 on bad arguments', async () => {
    const h = harness();
    expect(await run(['--data-dir', 'relative'], h.deps)).toBe(EXIT.usage);
    expect(await run([], h.deps)).toBe(EXIT.usage);
    expect(await run(['--wat', '1'], h.deps)).toBe(EXIT.usage);
  });

  it.each(['stdin', 'SIGTERM'])(
    'stops cleanly when %s ends during start-up: no READY, lock released',
    async (how) => {
      const dir = tempDir();
      const endNow = vi.fn();
      const h = harness({ endNow });
      let finishStart: () => void = () => {};
      h.deps.createApp = async (config) => {
        // the database is "opening": the stop arrives now, the app finishes later
        if (how === 'stdin') h.stdin.end();
        else h.signals.emit('SIGTERM');
        await new Promise<void>((resolve) => (finishStart = resolve));
        return createStubApp(config);
      };
      const done = run(['--data-dir', dir], h.deps);
      h.stdin.write(handshakeLine());
      await until(() => existsSync(path.join(dir, LOCK_FILE)));
      await new Promise((resolve) => setTimeout(resolve, 50));
      finishStart();
      expect(await done).toBe(EXIT.stopped);
      expect(isReady(h.out)).toBe(false);
      acquireLock(path.join(dir, LOCK_FILE))();
      // An ordinary exit would wait for the thread that checks the database
      expect(endNow).toHaveBeenCalledTimes(1);
    },
  );

  it('stops when stdin already ended with the handshake line', async () => {
    const h = harness();
    const done = run(['--data-dir', tempDir()], h.deps);
    h.stdin.end(handshakeLine());
    expect(await done).toBe(EXIT.stopped);
    expect(isReady(h.out)).toBe(false);
  });

  it('exits 1 when the app cannot start', async () => {
    const h = harness({
      createApp: () => {
        throw new Error('boom');
      },
    });
    const done = run(['--data-dir', tempDir()], h.deps);
    h.stdin.write(handshakeLine());
    expect(await done).toBe(EXIT.died);
    expect(h.logs.join('\n')).toContain('boom');
  });

  it('stops on a stdin error', async () => {
    const s = await started();
    s.stdin.destroy(new Error('x'));
    expect(await s.done).toBe(EXIT.stopped);
  });

  it('forces an exit when a stop takes too long', async () => {
    let forced = -1;
    const s = await started({
      shutdownMs: 20,
      forceExit: (code) => {
        forced = code;
      },
      createApp: (config) => ({
        listener: (_req, res) => void res.end(),
        close: () =>
          new Promise<void>((resolve) => setTimeout(resolve, 100)).then(() => void config),
      }),
    });
    s.stdin.end();
    await s.done;
    expect(forced).toBe(EXIT.died);
  });
});

describe('the development test launcher', () => {
  const env = { IMAGEPREP_ENV: 'development' };

  const args = (port: string, from: NodeJS.ProcessEnv, launcher = true) =>
    parseArgs(
      ['--data-dir', '/x', '--dev-test-port', port],
      from,
      launcher ? developmentLauncher : undefined,
    );

  it('is refused unless the process is a development one', () => {
    expect(args('8003', {})).toBeNull();
    expect(args('8003', { IMAGEPREP_ENV: 'desktop' })).toBeNull();
    expect(args('0', env)).toBeNull();
    expect(args('x', env)).toBeNull();
    expect(args('8003', env)).toEqual({ dataDir: '/x', testPort: 8003 });
  });

  it('brings its account reset, and not to an engine a shell started', () => {
    expect(developmentRoutes('development')).toHaveLength(1);
    expect(developmentRoutes('desktop')).toEqual([]);
  });

  it('answers 503 on its port until the app is there, to an Expect: 100-continue too', async () => {
    const http = await import('node:http');
    const { createServer } = await import('node:net');
    const port = await new Promise<number>((resolve) => {
      const server = createServer().listen(0, '127.0.0.1', () => {
        const found = (server.address() as { port: number }).port;
        server.close(() => resolve(found));
      });
    });
    const tokenFile = path.join(tempDir(), 'token');
    writeFileSync(tokenFile, LAUNCH, { mode: 0o600 });
    const h = harness({ env: { ...env, IMAGEPREP_LAUNCH_TOKEN_FILE: tokenFile } });
    h.deps.launcher = developmentLauncher;
    let started = false;
    let up: () => void = () => {};
    const wait = new Promise<void>((resolve) => (up = resolve));
    h.deps.createApp = async () => {
      started = true;
      await wait;
      return { listener: (_req, res) => void res.end('ok'), close: async () => {} };
    };
    const done = run(['--data-dir', tempDir(), '--dev-test-port', String(port)], h.deps);
    await until(() => started);
    const status = (headers: Record<string, string>) =>
      new Promise<number | undefined>((resolve, reject) => {
        const asked = http.request({ host: '127.0.0.1', port, method: 'POST', headers });
        asked.on('response', (response) => {
          response.resume();
          resolve(response.statusCode);
        });
        asked.on('error', reject);
        if (headers.Expect) asked.flushHeaders();
        else asked.end();
      });
    expect(await status({})).toBe(503);
    expect(await status({ Expect: '100-continue' })).toBe(503);
    up();
    await until(() => isReady(h.out));
    expect(await status({})).toBe(200);
    h.signals.emit('SIGTERM');
    expect(await done).toBe(EXIT.stopped);
  });

  it('is not in an engine that was given none: a usage error, whatever the environment says', async () => {
    expect(args('8003', env, false)).toBeNull();
    const h = harness({ env });
    expect(await run(['--data-dir', tempDir(), '--dev-test-port', '8003'], h.deps)).toBe(
      EXIT.usage,
    );
  });

  it('serves on the fixed port with the token file, with no handshake', async () => {
    const dir = tempDir();
    const tokenFile = path.join(tempDir(), 'token');
    writeFileSync(tokenFile, `${LAUNCH}\n`, { mode: 0o600 });
    const probe = await import('node:net');
    const free = await new Promise<number>((resolve) => {
      const server = probe.createServer().listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        server.close(() => resolve(port));
      });
    });
    const h = harness({
      env: { IMAGEPREP_ENV: 'development', IMAGEPREP_LAUNCH_TOKEN_FILE: tokenFile },
    });
    h.deps.launcher = developmentLauncher;
    let env = '';
    let main = '';
    let shared = '';
    h.deps.createApp = (config) => {
      env = config.env;
      shared = config.installDir;
      main = config.mainToken;
      return { listener: (_req, res) => void res.end('ok'), close: async () => {} };
    };
    const done = run(['--data-dir', dir, '--dev-test-port', String(free)], h.deps);
    await until(() => isReady(h.out));
    expect(readyAt(h.out)).toEqual({ port: free });
    expect(env).toBe('development');
    expect(shared).toBe(path.join(dir, 'shared'));
    // the tests work it out the same way: the path routes are their only way in for a file
    expect(main).toBe(developmentMainToken(LAUNCH));
    expect(main).toBe(kitMainToken(LAUNCH));
    // stdin's end does not stop it; SIGTERM does
    h.stdin.end();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await fetch(`http://127.0.0.1:${free}/`)).status).toBe(200);
    h.signals.emit('SIGTERM');
    expect(await done).toBe(EXIT.stopped);
  });

  it('is no development engine when the shell starts it, and takes the handshake’s main token', async () => {
    let main = '';
    let kind = '';
    // even with the development environment set: the launcher is its argument, which no shell passes
    const s = await started({
      env: { IMAGEPREP_ENV: 'development' },
      launcher: developmentLauncher,
      createApp: (config) => {
        main = config.mainToken;
        kind = config.env;
        return createStubApp(config);
      },
    });
    expect(main).toBe(MAIN);
    expect(main).not.toBe(developmentMainToken(LAUNCH));
    // and it is not a development engine
    expect(kind).toBe('desktop');
    s.stdin.end();
    await s.done;
  });

  it('refuses a missing token file (exit 2)', async () => {
    const h = harness({ env });
    h.deps.launcher = developmentLauncher;
    expect(await run(['--data-dir', tempDir(), '--dev-test-port', '8003'], h.deps)).toBe(
      EXIT.handshake,
    );
  });

  it('exits 1 when the port is taken', async () => {
    const { createServer } = await import('node:net');
    const first = createServer();
    await new Promise<void>((resolve) => first.listen(0, '127.0.0.1', resolve));
    const { port } = first.address() as { port: number };
    const tokenFile = path.join(tempDir(), 'token');
    writeFileSync(tokenFile, LAUNCH);
    const h = harness({ env: { ...env, IMAGEPREP_LAUNCH_TOKEN_FILE: tokenFile } });
    h.deps.launcher = developmentLauncher;
    expect(await run(['--data-dir', tempDir(), '--dev-test-port', String(port)], h.deps)).toBe(
      EXIT.died,
    );
    first.close();
  });
});
