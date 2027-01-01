// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What Node's permission model gives a worker on the pinned Node, and what it does not. The first block is what
 * it refuses: each attempt is made inside a real worker child. The second pins what it leaves open, so a change of
 * Node that closes or opens something shows here.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROFILES,
  permissionArgs,
  realPath,
  spawnWorker,
  type WorkerOptions,
} from '../src/index.js';
import { bundles, removeBundles } from './bundle.js';
import { limit } from '../../../test/machine.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let entry = '';
let outside = '';
beforeAll(async () => {
  entry = (await bundles()).worker;
  outside = realPath(mkdtempSync(path.join(os.tmpdir(), 'imageprep-outside-')));
  writeFileSync(path.join(outside, 'secret.txt'), 'secret');
});
afterAll(() => {
  removeBundles();
  rmSync(outside, { recursive: true, force: true });
});

async function attempt(
  what: string,
  extra: Record<string, unknown> = {},
  options: Partial<WorkerOptions> = {},
): Promise<string> {
  const worker = spawnWorker({
    entry,
    budgetMs: limit(20_000),
    rssCapBytes: 4 * 2 ** 30,
    reuse: true,
    ...options,
  });
  try {
    return await worker.call<string>({ op: 'attempt', what, ...extra });
  } finally {
    await worker.close();
  }
}

const DENIED = 'ERR_ACCESS_DENIED';

describe('a confined worker (profile parse)', () => {
  it('cannot read outside its folder, nor list a parent', async () => {
    expect(await attempt('read', { target: path.join(outside, 'secret.txt') })).toBe(DENIED);
    expect(await attempt('list', { target: outside })).toBe(DENIED);
    expect(await attempt('list', { target: os.homedir() })).toBe(DENIED);
  });

  it('cannot write outside its folder', async () => {
    expect(await attempt('write', { target: path.join(outside, 'new.txt') })).toBe(DENIED);
  });

  it('can write inside its folder, and read a path it was granted', async () => {
    const worker = spawnWorker({
      entry,
      budgetMs: limit(20_000),
      rssCapBytes: 4 * 2 ** 30,
      reuse: true,
      readPaths: [path.join(outside, 'secret.txt')],
    });
    expect(
      await worker.call<string>({
        op: 'attempt',
        what: 'write',
        target: path.join(worker.folder, 'a'),
      }),
    ).toBe('allowed');
    expect(
      await worker.call<string>({
        op: 'attempt',
        what: 'read',
        target: path.join(outside, 'secret.txt'),
      }),
    ).toBe('allowed');
    expect(
      await worker.call<string>({
        op: 'attempt',
        what: 'write',
        target: path.join(outside, 'secret.txt'),
      }),
    ).toBe(DENIED);
    await worker.close();
  });

  it('cannot start a process, from the main thread or a thread', async () => {
    expect(await attempt('spawn')).toBe(DENIED);
    expect(await attempt('spawn-in-thread')).toBe(DENIED);
  });

  it('cannot start a thread, with the limits or without them', async () => {
    expect(await attempt('read-in-thread', { target: path.join(outside, 'secret.txt') })).toBe(
      DENIED,
    );
    const target = path.join(outside, 'from-a-thread');
    expect(await attempt('write-in-free-thread', { target })).toBe(DENIED);
    expect(existsSync(target)).toBe(false);
  });

  it('has no SQLite, which opens a file anywhere', async () => {
    const target = path.join(outside, 'from-sqlite');
    expect(await attempt('sqlite', { target })).toBe('ERR_UNKNOWN_BUILTIN_MODULE');
    expect(existsSync(target)).toBe(false);
  });

  it.each([
    ['the upscale kind', { profile: 'upscale' }],
    ['a worker that may start a child', { allow: { childProcess: true } }],
  ] as const)('nor does %s have either', async (kind, options) => {
    const target = path.join(outside, `from ${kind}`);
    expect(await attempt('write-in-free-thread', { target }, options)).toBe(DENIED);
    expect(await attempt('sqlite', { target }, options)).toBe('ERR_UNKNOWN_BUILTIN_MODULE');
    expect(existsSync(target)).toBe(false);
  });

  it('cannot load a native addon, use WASI or open the inspector', async () => {
    expect(await attempt('addon', { target: path.join(outside, 'x.node') })).toBe(
      'ERR_DLOPEN_DISABLED',
    );
    expect(await attempt('wasi')).toBe(DENIED);
    expect(await attempt('inspector')).toBe(DENIED);
  });

  it('cannot make a link or move a file out of its folder', async () => {
    const worker = spawnWorker({
      entry,
      budgetMs: limit(20_000),
      rssCapBytes: 4 * 2 ** 30,
      reuse: true,
    });
    const link = path.join(worker.folder, 'link');
    const secret = path.join(outside, 'secret.txt');
    expect(
      await worker.call<string>({ op: 'attempt', what: 'symlink', target: link, to: secret }),
    ).toBe(DENIED);
    expect(
      await worker.call<string>({ op: 'attempt', what: 'hardlink', target: link, to: secret }),
    ).toBe(DENIED);
    await worker.close();
  });

  it('follows a link the HOST left in its folder: the host never plants one', async () => {
    const worker = spawnWorker({
      entry,
      budgetMs: limit(20_000),
      rssCapBytes: 4 * 2 ** 30,
      reuse: true,
    });
    const link = path.join(worker.folder, 'planted');
    try {
      symlinkSync(path.join(outside, 'secret.txt'), link);
    } catch (error) {
      // Windows without the privilege cannot make a link: nothing to show there.
      expect((error as NodeJS.ErrnoException).code).toBe('EPERM');
      await worker.close();
      return;
    }
    // This is the permission model's gap, pinned: a link already in a granted folder reaches anything.
    expect(await worker.call<string>({ op: 'attempt', what: 'read', target: link })).toBe(
      'allowed',
    );
    await worker.close();
  });
});

describe('what the permission model leaves open', () => {
  it('the pipeline kind, which runs native code anyway: a thread or SQLite writes anywhere', async () => {
    for (const what of ['write-in-free-thread', 'sqlite']) {
      const target = path.join(outside, `pipeline-${what}`);
      expect(await attempt(what, { target }, { profile: 'pipeline' })).toBe('allowed');
      expect(existsSync(target)).toBe(true);
    }
    // the plain way is refused there too
    expect(
      await attempt('write', { target: path.join(outside, 'new.txt') }, { profile: 'pipeline' }),
    ).toBe(DENIED);
  });

  it('the network: a confined worker can still listen and connect', async () => {
    expect(await attempt('listen')).toBe('allowed');
  });

  it('WebAssembly runs', async () => {
    expect(await attempt('wasm')).toBe('allowed');
  });
});

describe('profiles', () => {
  it('no kind may start a child', async () => {
    expect(await attempt('spawn', {}, { profile: 'parse' })).toBe(DENIED);
    expect(await attempt('spawn', {}, { profile: 'upscale' })).toBe(DENIED);
    expect(await attempt('spawn', {}, { profile: 'pipeline' })).toBe(DENIED);
  });

  it('an override gives a kind one more thing; without the flags the same read works (the control)', async () => {
    expect(await attempt('spawn', {}, { allow: { childProcess: true } })).toBe('allowed');
    // No profile is unconfined, so the control is a plain Node with no flags reading the file the workers may not.
    const plain = spawnSync(
      process.execPath,
      [
        '-e',
        `process.stdout.write(require('node:fs').readFileSync(process.argv[1], 'utf8'))`,
        path.join(outside, 'secret.txt'),
      ],
      { encoding: 'utf8', env: {} },
    );
    expect(plain.stdout).toBe('secret');
    expect(Object.keys(PROFILES).sort()).toEqual(['parse', 'pipeline', 'upscale']);
  });

  it('builds the flags per kind and refuses a comma in a path', () => {
    const base = { entry, folder: os.tmpdir(), readPaths: [outside] };
    const flags = (name: keyof typeof PROFILES) =>
      permissionArgs({ ...base, profile: PROFILES[name] });
    expect(flags('upscale')).toContain('--allow-addons');
    expect(flags('upscale')).not.toContain('--allow-child-process');
    expect(flags('parse')).not.toContain('--allow-addons');
    expect(() => permissionArgs({ ...base, profile: PROFILES.parse, folder: '/tmp/a,b' })).toThrow(
      /comma/,
    );
  });
});

describe('the pinned Node and path forms', () => {
  it('runs on the Node the engine pins (the permission facts are measured on it)', () => {
    const pinned = readFileSync(path.resolve(here, '../../../../.node-version'), 'utf8').trim();
    expect(process.version).toBe(`v${pinned}`);
  });

  it('does not let a granted file open its siblings that share the prefix', async () => {
    const dir = realPath(mkdtempSync(path.join(os.tmpdir(), 'imageprep-prefix-')));
    try {
      writeFileSync(path.join(dir, 'a.png'), 'a');
      writeFileSync(path.join(dir, 'a.png.secret'), 'secret');
      writeFileSync(path.join(dir, 'a.pngx'), 'x');
      const worker = spawnWorker({
        entry,
        budgetMs: limit(20_000),
        rssCapBytes: 4 * 2 ** 30,
        readPaths: [path.join(dir, 'a.png')],
        reuse: true,
      });
      const read = (file: string) =>
        worker.call<string>({ op: 'attempt', what: 'read', target: path.join(dir, file) });
      expect(await read('a.png')).toBe('allowed');
      expect(await read('a.png.secret')).toBe(DENIED);
      expect(await read('a.pngx')).toBe(DENIED);
      await worker.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a path the flags cannot carry: a comma or a star', () => {
    for (const bad of ['/tmp/a,b', '/tmp/a*', '/tmp/*']) {
      expect(() => realPath(bad)).toThrow(/comma or a star/);
    }
  });
});
