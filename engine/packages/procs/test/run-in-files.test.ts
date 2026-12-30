// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `createRunIn`'s `inputs` and `collect`: a worker reads files staged into its own folder, never a library
// path, and what it writes there is read back before the folder is removed.
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRunIn, ProcError } from '../src/index.js';
import { bundles, removeBundles, type Bundles } from './bundle.js';
import { limit } from '../../../test/machine.mjs';

let files: Bundles;
let scratch: string;
const limits = { deadlineMs: limit(20_000), memoryBytes: 2 ** 32 };

beforeAll(async () => {
  files = await bundles();
  scratch = mkdtempSync(path.join(os.tmpdir(), 'imageprep-runin-'));
});
afterAll(() => {
  removeBundles();
  rmSync(scratch, { recursive: true, force: true });
});

describe('createRunIn inputs and collect', () => {
  const runIn = () => createRunIn({ entries: { pipeline: files.worker }, tempRoot: scratch });

  it('stages bytes and a host file into the worker folder, and reads back what the worker wrote', async () => {
    const source = path.join(scratch, 'source.bin');
    writeFileSync(source, 'from the library');
    let folder = '';
    let written = '';
    const answers = [] as string[];
    for (const input of [
      { name: 'input.bin', data: Buffer.from('bytes the host holds') },
      { name: 'input.bin', source },
    ]) {
      answers.push(
        await runIn()<unknown, string>(
          'pipeline',
          { op: 'attempt', what: 'read', target: 'input.bin' },
          { ...limits, inputs: [input] },
        ),
      );
    }
    expect(answers).toEqual(['allowed', 'allowed']);
    // the worker writes beside its input; collect sees it, and the folder is gone afterwards
    expect(
      await runIn()<unknown, string>(
        'pipeline',
        { op: 'attempt', what: 'write', target: 'out.txt' },
        {
          ...limits,
          inputs: [{ name: 'input.bin', data: Buffer.from('x') }],
          collect: (file) => {
            folder = path.dirname(file('out.txt'));
            written = readFileSync(file('out.txt'), 'utf8');
          },
        },
      ),
    ).toBe('allowed');
    expect(written).toBe('x');
    expect(existsSync(folder)).toBe(false);
  });

  it('refuses a source that is a link, a name that leaves the folder, and an aborted call; the folder never stays', async () => {
    const real = path.join(scratch, 'real.bin');
    writeFileSync(real, 'secret');
    const link = path.join(scratch, 'link.bin');
    symlinkSync(real, link);
    const before = (await import('node:fs'))
      .readdirSync(scratch)
      .filter((n) => n.startsWith('imageprep-worker-'));
    await expect(
      runIn()(
        'pipeline',
        { op: 'echo' },
        { ...limits, inputs: [{ name: 'input.bin', source: link }] },
      ),
    ).rejects.toThrow();
    for (const name of ['../escape.bin', '/etc/hosts', '']) {
      await expect(
        runIn()(
          'pipeline',
          { op: 'echo' },
          { ...limits, inputs: [{ name, data: Buffer.from('x') }] },
        ),
      ).rejects.toThrow();
    }
    await expect(
      runIn()('pipeline', { op: 'echo' }, { ...limits, signal: AbortSignal.abort() }),
    ).rejects.toBeInstanceOf(ProcError);
    const after = (await import('node:fs'))
      .readdirSync(scratch)
      .filter((n) => n.startsWith('imageprep-worker-'));
    expect(after).toEqual(before);
    expect(existsSync(path.join(scratch, '..', 'escape.bin'))).toBe(false);
  });

  it('staging counts against the deadline and stops on a cancel, and the folder never stays', async () => {
    // a large sparse file: reading it takes many 1 MiB chunks, so the clock and the signal get their turn
    const big = path.join(scratch, 'sparse.bin');
    writeFileSync(big, '');
    truncateSync(big, 600 * 2 ** 20);
    const before = readdirSync(scratch).filter((n) => n.startsWith('imageprep-worker-'));
    await expect(
      runIn()(
        'pipeline',
        { op: 'echo' },
        { ...limits, deadlineMs: 1, inputs: [{ name: 'input.bin', source: big }] },
      ),
    ).rejects.toMatchObject({ kind: 'deadline' });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 1);
    await expect(
      runIn()(
        'pipeline',
        { op: 'echo' },
        { ...limits, signal: controller.signal, inputs: [{ name: 'input.bin', source: big }] },
      ),
    ).rejects.toMatchObject({ kind: 'aborted' });
    expect(readdirSync(scratch).filter((n) => n.startsWith('imageprep-worker-'))).toEqual(before);
    // what staging took is taken off the worker's own deadline: a worker that sleeps past what is left is killed
    await expect(
      runIn()('pipeline', { op: 'echo' }, { ...limits, deadlineMs: Number.NaN }),
    ).rejects.toThrow();
  });

  it('a source larger than its limit is refused', async () => {
    const source = path.join(scratch, 'big.bin');
    writeFileSync(source, Buffer.alloc(2048));
    await expect(
      runIn()(
        'pipeline',
        { op: 'echo' },
        { ...limits, inputs: [{ name: 'input.bin', source, maxBytes: 1024 }] },
      ),
    ).rejects.toThrow(/larger/);
  });

  it('collect does not run when the worker failed, and its own error is the call error', async () => {
    let ran = false;
    await expect(
      runIn()('pipeline', { op: 'fail' }, { ...limits, collect: () => void (ran = true) }),
    ).rejects.toBeInstanceOf(ProcError);
    expect(ran).toBe(false);
    await expect(
      runIn()(
        'pipeline',
        { op: 'echo' },
        {
          ...limits,
          collect: (file) => void file('missing/../../escape'),
        },
      ),
    ).rejects.toThrow();
  });
});
