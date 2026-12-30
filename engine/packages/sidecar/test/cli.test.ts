// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { main, type ProcessLike } from '../src/cli.js';
import { EXIT } from '../src/index.js';
import { createStubApp } from './stub-app.js';
import { cleanup, handshakeLine, tempDir, until, isReady } from './helpers.js';

afterEach(cleanup);

describe('main', () => {
  it('wires console to stderr, runs, and exits with the run code', async () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const exits: number[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const proc = Object.assign(emitter, {
      argv: ['node', 'sidecar.mjs', '--data-dir', tempDir()],
      env: {},
      stdin,
      exit: (code: number) => void exits.push(code),
    }) as unknown as ProcessLike;
    const target = { ...console };
    const done = main(
      proc,
      createStubApp,
      { stdout: (t) => out.push(t), stderr: (t) => err.push(t) },
      target,
    );
    stdin.write(handshakeLine());
    await until(() => isReady(out));
    target.log('from a library');
    expect(err).toContain('from a library\n');
    expect(out).toHaveLength(2); // STARTING and READY: nothing of the console's
    emitter.emit('uncaughtException', new Error('late'));
    expect(exits).toEqual([EXIT.died]);
    expect(err.join('')).toContain('uncaught: late');
    stdin.end();
    await done;
    expect(exits.at(-1)).toBe(EXIT.stopped);
  });
});
