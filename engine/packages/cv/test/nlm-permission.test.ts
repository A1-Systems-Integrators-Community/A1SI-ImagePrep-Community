// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The NLM threads under the permission model of a `pipeline` worker: an `eval` worker thread reads no file, so a process
// that may read only its bundle and the natives still runs them with `--allow-worker`, and cannot without it.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { limit } from '../../../test/machine.mjs';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('under the permission model of a pipeline worker', () => {
  it(
    'runs the threads with --allow-worker, and the step cannot start them without it',
    async () => {
      // inside node_modules so the bundle resolves sharp the way a package does; the grant is on the real path
      const cache = path.join(engine, 'node_modules/.cache/imageprep-perf');
      mkdirSync(cache, { recursive: true });
      const dir = realpathSync(mkdtempSync(path.join(cache, 'nlm-perm-')));
      try {
        await build({
          entryPoints: [path.join(engine, 'packages/cv/src/nlm.ts')],
          bundle: true,
          platform: 'node',
          format: 'esm',
          target: 'node24',
          external: ['sharp'],
          outfile: path.join(dir, 'nlm.mjs'),
          logLevel: 'error',
        });
        writeFileSync(
          path.join(dir, 'run.mjs'),
          `import { fastNlMeans, fastNlMeansThreaded, liveNlmThreads } from './nlm.mjs';
const w = 48, h = 70, src = new Uint8Array(w * h);
for (let i = 0; i < src.length; i++) src[i] = (i * 37 + (i >> 5) * 11) % 251;
const one = fastNlMeans(src, w, h, 1, 10);
const many = await fastNlMeansThreaded(src, w, h, 1, 10, { threads: 2 });
console.log(JSON.stringify({ same: Buffer.from(many).equals(Buffer.from(one)), live: liveNlmThreads() }));`,
        );
        const flags = [
          '--permission',
          `--allow-fs-read=${dir}`,
          `--allow-fs-read=${path.join(engine, 'node_modules')}`,
          '--allow-addons',
        ];
        const run = (extra: string[]) =>
          spawnSync(process.execPath, [...flags, ...extra, path.join(dir, 'run.mjs')], {
            encoding: 'utf8',
            env: {},
          });
        const ok = run(['--allow-worker']);
        expect(ok.status, ok.stderr).toBe(0);
        expect(JSON.parse(ok.stdout.trim().split('\n').at(-1)!)).toEqual({ same: true, live: 0 });
        const denied = run([]);
        expect(denied.status).not.toBe(0);
        // and it is the permission model that refuses, not some other failure
        expect(denied.stderr).toMatch(/could not start a worker thread/);
        writeFileSync(
          path.join(dir, 'probe.mjs'),
          `import { Worker } from 'node:worker_threads';
try { new Worker('1', { eval: true }); console.log('started'); } catch (e) { console.log(e.code); }`,
        );
        const probe = spawnSync(process.execPath, [...flags, path.join(dir, 'probe.mjs')], {
          encoding: 'utf8',
          env: {},
        });
        expect(probe.stdout.trim()).toBe('ERR_ACCESS_DENIED');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    limit(60000),
  );
});
