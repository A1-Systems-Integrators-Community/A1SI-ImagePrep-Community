// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PLATFORMS,
  archiveName,
  fetchNode,
  parseShasums,
  platformKey,
  verifyFile,
  withNodeVersion,
  // @ts-expect-error plain JavaScript tooling, no declarations
} from '../../scripts/fetch-node.mjs';

const engine = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(engine, '..');

describe('scripts/fetch-node.mjs', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(engine, 'node.lock.json'), 'utf8'));

  it('pins one Node 24 version, in step with .node-version, with a SHA-256 for every platform', () => {
    expect(lock.version).toMatch(/^24\.\d+\.\d+$/);
    expect(fs.readFileSync(path.join(repo, '.node-version'), 'utf8').trim()).toBe(lock.version);
    expect(Object.keys(lock.files).sort()).toEqual([...PLATFORMS].sort());
    for (const key of PLATFORMS) {
      expect(lock.files[key].file).toBe(archiveName(lock.version, key));
      expect(lock.files[key].sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('re-pins what a package.json accepts, and touches nothing else in it', () => {
    for (const dir of ['desktop', 'e2e', 'engine', 'frontend']) {
      const text = fs.readFileSync(path.join(repo, dir, 'package.json'), 'utf8');
      const next = withNodeVersion(text, '24.99.1');
      expect(JSON.parse(next).devEngines.runtime.version).toBe('24.99.1');
      expect(withNodeVersion(next, lock.version)).toBe(text);
    }
    expect(() => withNodeVersion('{"name": "x"}', '24.99.1')).toThrow(/names no Node/);
  });

  it('maps this OS and arch, and refuses others', () => {
    expect(platformKey('darwin', 'arm64')).toBe('darwin-arm64');
    expect(platformKey('win32', 'x64')).toBe('win-x64');
    expect(() => platformKey('freebsd', 'x64')).toThrow(/no pinned Node/);
    expect(() => platformKey('linux', 'ia32')).toThrow(/no pinned Node/);
  });

  it('parses SHASUMS256.txt', () => {
    const h = 'a'.repeat(64);
    expect(parseShasums(`${h}  node-v1-linux-x64.tar.gz\nnot a line\n`)).toEqual({
      'node-v1-linux-x64.tar.gz': h,
    });
  });

  it('refuses a file whose SHA-256 differs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-node-'));
    const file = path.join(dir, 'x');
    fs.writeFileSync(file, 'abc');
    const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    expect(() => verifyFile(file, abc, 'x')).not.toThrow();
    expect(() => verifyFile(file, 'b'.repeat(64), 'x')).toThrow(/SHA-256 mismatch/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('fetchNode (with a fake nodejs.org)', () => {
  const VERSION = '24.0.0';
  const KEY = 'linux-x64';
  const FILE = archiveName(VERSION, KEY);
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  /** A temp area with a lock, a pin and a real tar.gz holding bin/node. */
  function setup(opts: { sums?: () => string } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-node-fake-'));
    dirs.push(root);
    const src = path.join(root, 'src', `node-v${VERSION}-${KEY}`, 'bin');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'node'), 'pretend node binary');
    execFileSync('tar', ['-czf', FILE, '-C', 'src', `node-v${VERSION}-${KEY}`], { cwd: root });
    const bytes = fs.readFileSync(path.join(root, FILE));
    const real = createHash('sha256').update(bytes).digest('hex');
    const lockFile = path.join(root, 'node.lock.json');
    const pinFile = path.join(root, '.node-version');
    fs.writeFileSync(
      lockFile,
      JSON.stringify({ version: VERSION, files: { [KEY]: { file: FILE, sha256: real } } }),
    );
    fs.writeFileSync(pinFile, `${VERSION}\n`);
    const calls: string[] = [];
    const served = { bytes };
    const fetchImpl = async (url: string) => {
      calls.push(url);
      if (url.endsWith('SHASUMS256.txt'))
        return new Response(`${opts.sums ? opts.sums() : real}  ${FILE}\n`);
      return new Response(served.bytes);
    };
    const dest = path.join(root, 'out', 'node');
    const options = { dest, key: KEY, lockFile, pinFile, fetchImpl };
    return { dest, pinFile, calls, served, options };
  }

  it('installs, records the binary hash, and reuses the install only while the binary is unchanged', async () => {
    const s = setup();
    const bin = await fetchNode(s.options);
    expect(fs.readFileSync(bin, 'utf8')).toBe('pretend node binary');
    expect(fs.readFileSync(path.join(s.dest, '.node-version'), 'utf8').trim()).toBe(VERSION);
    expect(fs.readFileSync(path.join(s.dest, '.node-sha256'), 'utf8').trim()).toBe(
      createHash('sha256').update('pretend node binary').digest('hex'),
    );
    const afterFirst = s.calls.length;
    await fetchNode(s.options);
    expect(s.calls.length).toBe(afterFirst); // cached: no network

    fs.writeFileSync(bin, 'a replaced binary');
    await fetchNode(s.options);
    expect(s.calls.length).toBeGreaterThan(afterFirst); // fetched and verified again
    expect(fs.readFileSync(bin, 'utf8')).toBe('pretend node binary');
  });

  it("refuses when the lock's hash differs from nodejs.org's SHASUMS256.txt, before any download", async () => {
    const s = setup({ sums: () => 'c'.repeat(64) });
    await expect(fetchNode(s.options)).rejects.toThrow(
      /differs from nodejs.org's SHASUMS256.txt; refusing/,
    );
    expect(s.calls.some((u) => u.endsWith(FILE))).toBe(false);
    expect(fs.existsSync(s.dest)).toBe(false);
  });

  it('refuses a tampered archive and installs nothing', async () => {
    const s = setup();
    s.served.bytes = Buffer.from('not the archive');
    await expect(fetchNode(s.options)).rejects.toThrow(/SHA-256 mismatch/);
    expect(fs.existsSync(s.dest)).toBe(false);
    expect(fs.readdirSync(path.dirname(s.dest))).toEqual([]); // the work folder is gone too
  });

  it('refuses when the pin file and the lock disagree', async () => {
    const s = setup();
    fs.writeFileSync(s.pinFile, '24.9.9\n');
    await expect(fetchNode(s.options)).rejects.toThrow(/disagree/);
  });
});
