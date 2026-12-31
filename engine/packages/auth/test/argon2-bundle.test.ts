// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The Argon2 worker as the app has it: bundled, in a file beside the sidecar's.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
import { limit } from '../../../test/machine.mjs';

const ENGINE = path.resolve(import.meta.dirname, '../../..');
const REPO = path.resolve(ENGINE, '..');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-argon2-')));
  dirs.push(dir);
  return dir;
};

describe('the built Argon2 worker', () => {
  it('hashes and verifies from the bundled files, found beside the bundle as the packaged app does', async () => {
    const dir = tempDir();
    const entry = path.join(dir, 'entry.ts');
    fs.writeFileSync(
      entry,
      `import { argon2idHasher } from ${JSON.stringify(path.join(ENGINE, 'packages/auth/src/index.ts'))};
const hasher = argon2idHasher({ memoryKiB: 8, iterations: 1, parallelism: 1 });
const hash = await hasher.hash('a bundled password');
console.log(JSON.stringify([hash.startsWith('$argon2id$'), await hasher.verify(hash, 'a bundled password'), await hasher.verify(hash, 'other')]));
await hasher.close();
`,
    );
    const common = {
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      logLevel: 'error',
      outExtension: { '.js': '.mjs' },
    } as const;
    await build({
      ...common,
      entryPoints: { sidecar: entry },
      outdir: path.join(dir, 'dist'),
      banner: {
        js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
      },
    });
    await build({
      ...common,
      entryPoints: { 'auth-argon2': path.join(ENGINE, 'packages/auth/src/worker/argon2.ts') },
      outdir: path.join(dir, 'dist/workers'),
      banner: {
        js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
      },
    });
    const pinned = path.join(
      REPO,
      '.dev',
      'node',
      process.platform === 'win32' ? 'node.exe' : 'bin/node',
    );
    const node = fs.existsSync(pinned) ? pinned : process.execPath;
    const ran = spawnSync(node, [path.join(dir, 'dist/sidecar.mjs')], {
      encoding: 'utf8',
      timeout: limit(60_000),
    });
    // node:sqlite (pulled in through the db package) warns that it is experimental; nothing else may be said.
    const stderr = ran.stderr
      .split('\n')
      .filter((line) => line.trim() && !/ExperimentalWarning|--trace-warnings/.test(line));
    expect([ran.status, stderr]).toEqual([0, []]);
    expect(JSON.parse(ran.stdout)).toEqual([true, true, false]);
  });
});
