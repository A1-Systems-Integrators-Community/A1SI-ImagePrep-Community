// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { EventEmitter } from 'node:events';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { buildUploadWorker as buildParseWorker } from '@imageprep/testkit';
import { type RunDeps } from '../src/index.js';
import { createStubApp } from './stub-app.js';
import { limit } from '../../../test/machine.mjs';

/**
 * `<distDir>/workers/tasks-upload.mjs`, the entry `composeApp` runs an upload's parse in (without it every upload is
 * refused); `source` puts another entry under that name.
 */
export const buildUploadWorker = (
  distDir: string,
  source = 'packages/tasks/src/worker/upload.ts',
): Promise<void> => buildParseWorker(path.join(distDir, 'workers'), { 'tasks-upload': source });

export const LAUNCH = 'L'.repeat(43);
export const MAIN = 'M'.repeat(43);
export const SECRETS = { SECRET_KEY: 's'.repeat(64) };

export function handshakeLine(over: Record<string, unknown> = {}): string {
  return `${JSON.stringify({
    launch_token: LAUNCH,
    main_token: MAIN,
    allowed_origin: 'app://imageprep',
    install_dir: path.join(tempDir(), 'shared'),
    secrets: SECRETS,
    ...over,
  })}\n`;
}

const dirs: string[] = [];
export function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-sidecar-test-'));
  dirs.push(dir);
  return dir;
}
export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function harness(over: Partial<RunDeps> = {}) {
  const stdin = new PassThrough();
  const signals = new EventEmitter();
  const out: string[] = [];
  const logs: string[] = [];
  const deps: RunDeps = {
    stdin,
    signals,
    writeStdout: (text) => out.push(text),
    log: (line) => logs.push(line),
    env: {},
    createApp: createStubApp,
    shutdownMs: 5000,
    forceExit: () => {},
    ...over,
  };
  return { deps, stdin, signals, out, logs };
}

export async function until(check: () => boolean, ms = limit(5000)): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export const isReady = (out: string[]) => out.some((line) => line.startsWith('READY '));

/** What the `READY` line names: the shell's socket, or the test launcher's port. */
export function readyAt(out: string[]): { socket?: string; port?: number } {
  const match = /^READY (\{.*\})\n$/.exec(out.at(-1) ?? '');
  return JSON.parse(match?.[1] ?? '{}') as { socket?: string; port?: number };
}

/** A GET on the engine's socket, with the shell's `Host`. */
export function ask(
  socketPath: string,
  url: string,
  headers: Record<string, string> = { 'X-ImagePrep-Launch-Token': LAUNCH },
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ socketPath, host: 'localhost', path: url, headers, agent: false }, (res) => {
        let text = '';
        res.on('data', (c: Buffer) => (text += c.toString()));
        res.on('end', () => resolve({ status: res.statusCode!, text }));
      })
      .on('error', reject);
  });
}
