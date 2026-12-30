// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The packaging tools: what the stage keeps, what the audit refuses and what the smoke compares. The
// package itself is built and checked by `ci-package.yml`; these are the parts that run anywhere.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FORBIDDEN_ENTITLEMENTS,
  PATH_LIMIT,
  findEngine,
  longestPath,
  nameProblems,
  scanFile,
  secretProblems,
  // @ts-expect-error plain JavaScript tooling, no declarations
} from '../tools/package-audit.mjs';
import {
  lockProblems,
  nativeVersions,
  otherTarget,
  runtimeClosure,
  // @ts-expect-error plain JavaScript tooling, no declarations
} from '../tools/package-stage.mjs';
// @ts-expect-error plain JavaScript tooling, no declarations
import { treeDifferences, treeHashes } from '../tools/package-smoke.mjs';

const root = path.resolve(import.meta.dirname, '..');
const dirs: string[] = [];
const temp = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'package-tools-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const put = (file: string, text: string | Buffer): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

describe('package-stage: what the natives are', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));

  it('takes the versions of the engine lockfile, not a copy of them', () => {
    const versions = nativeVersions(lock);
    expect(Object.keys(versions).sort()).toEqual(['onnxruntime-node', 'sharp']);
    expect(versions.sharp).toBe(lock.packages['node_modules/sharp'].version);
    expect(() => nativeVersions({ packages: {} })).toThrow(/no sharp/);
  });

  it('accepts an install that is the lock and names every difference', () => {
    const entry = { version: '1.0.0', integrity: 'sha512-a' };
    const engine = { packages: { 'node_modules/a': entry, 'node_modules/b': entry } };
    expect(lockProblems({ packages: { '': {}, 'node_modules/a': entry } }, engine)).toEqual([]);
    expect(
      lockProblems(
        {
          packages: {
            'node_modules/a': { ...entry, version: '1.0.1' },
            'node_modules/b': { version: '1.0.0', integrity: 'sha512-other' },
            'node_modules/c': entry,
            'node_modules/d': { version: '1.0.0' },
          },
        },
        { packages: { ...engine.packages, 'node_modules/d': entry } },
      ),
    ).toEqual([
      'node_modules/a: 1.0.1 installed, 1.0.0 locked',
      'node_modules/b: integrity differs from engine/package-lock.json',
      'node_modules/c is not in engine/package-lock.json',
      'node_modules/d: integrity differs from engine/package-lock.json',
    ]);
  });

  it('judges only what ships: a pruned package that floated to a newer version is not a problem, a shipped one is', () => {
    const entry = { version: '1.0.0', integrity: 'sha512-a' };
    const engine = { packages: { 'node_modules/a': entry, 'node_modules/gone': entry } };
    const floated = {
      packages: { 'node_modules/a': entry, 'node_modules/gone': { ...entry, version: '1.0.1' } },
    };
    expect(lockProblems(floated, engine, new Set(['node_modules/a']))).toEqual([]);
    expect(lockProblems(floated, engine)).toHaveLength(1);
    expect(
      lockProblems(
        { packages: { 'node_modules/a': { ...entry, version: '1.0.2' } } },
        engine,
        new Set(['node_modules/a']),
      ),
    ).toEqual(['node_modules/a: 1.0.2 installed, 1.0.0 locked']);
  });

  it('keeps sharp, its libvips and onnxruntime-common, and drops the install-time and fallback packages', () => {
    const keep = runtimeClosure({
      packages: {
        'node_modules/sharp': {
          dependencies: { 'detect-libc': '^2' },
          optionalDependencies: { '@img/sharp-linux-x64': '1', '@img/sharp-wasm32': '1' },
        },
        'node_modules/detect-libc': {},
        'node_modules/@img/sharp-linux-x64': {
          optionalDependencies: { '@img/sharp-libvips-linux-x64': '1' },
        },
        'node_modules/@img/sharp-libvips-linux-x64': {},
        'node_modules/@img/sharp-wasm32': { dependencies: { '@emnapi/runtime': '1' } },
        'node_modules/@emnapi/runtime': {},
        'node_modules/onnxruntime-node': {
          dependencies: { 'adm-zip': '1', 'onnxruntime-common': '1' },
        },
        'node_modules/onnxruntime-common': {},
        'node_modules/adm-zip': {},
      },
    });
    expect([...keep].sort()).toEqual([
      'node_modules/@img/sharp-libvips-linux-x64',
      'node_modules/@img/sharp-linux-x64',
      'node_modules/detect-libc',
      'node_modules/onnxruntime-common',
      'node_modules/onnxruntime-node',
      'node_modules/sharp',
    ]);
  });

  it('keeps one OS and architecture of onnxruntime-node', () => {
    expect(otherTarget(['darwin'], 'darwin', 'arm64')).toBe(false);
    expect(otherTarget(['linux'], 'darwin', 'arm64')).toBe(true);
    expect(otherTarget(['darwin', 'arm64'], 'darwin', 'arm64')).toBe(false);
    expect(otherTarget(['darwin', 'x64'], 'darwin', 'arm64')).toBe(true);
    expect(otherTarget(['win32', 'x64'], 'win32', 'x64')).toBe(false);
  });
});

describe('package-audit', () => {
  it('refuses Python, torch, OpenCV, source maps, key files and profile files by name', () => {
    const app = temp();
    put(path.join(app, 'resources/engine/dist/sidecar.mjs'), 'ok');
    put(path.join(app, 'resources/engine/dist/sidecar.mjs.map'), '{}');
    put(path.join(app, 'resources/python3.13/python3.13'), '');
    put(path.join(app, 'resources/x/__pycache__/m.cpython-313.pyc'), '');
    put(path.join(app, 'resources/torch/lib.so'), '');
    put(path.join(app, 'resources/cv2/cv2.so'), '');
    put(path.join(app, 'resources/server.pem'), '');
    put(path.join(app, 'resources/data/profile-secrets.bin'), '');
    put(path.join(app, 'resources/.env.production'), '');
    put(path.join(app, 'resources/engine/dist/sidecar-dev.mjs'), '');
    const problems: string[] = nameProblems(app);
    for (const needle of [
      'sidecar.mjs.map',
      'python3.13',
      'm.cpython-313.pyc',
      'torch',
      'cv2',
      'server.pem',
      'profile-secrets.bin',
      '.env.production',
      'sidecar-dev.mjs',
    ])
      expect(
        problems.some((p) => p.includes(needle)),
        needle,
      ).toBe(true);
    expect(
      problems.some((p) => p.startsWith(path.join('resources', 'engine', 'dist', 'sidecar.mjs:'))),
    ).toBe(false);
  });

  it('finds a secret in any file, binary or not, even across a read boundary, and no false alarm', () => {
    const dir = temp();
    const pem = `${'-----BEGIN ' + 'PRIVATE KEY-----'}\n${'A'.repeat(70)}\n${'-----END ' + 'PRIVATE KEY-----'}`;
    const cases: Array<[string, string, string]> = [
      ['key.txt', pem, 'a private key'],
      ['aws', `x ${'AKIA'}${'ABCDEFGHIJKLMNOP'} y`, 'AWS'],
      ['gh', `ghp_${'a'.repeat(36)}`, 'GitHub'],
      ['google', `${'AIza'}${'b'.repeat(35)}`, 'Google'],
      ['configured', `SECRET_KEY = '${'k'.repeat(24)}'`, 'configured secret'],
      ['launcher', 'name === "--dev-test-port"', 'development engine'],
      ['reset', "app.post('/dev-test/reset-local-account/'", 'development engine'],
    ];
    for (const [name, text, what] of cases) {
      const file = put(
        path.join(dir, name),
        Buffer.concat([Buffer.alloc(8 * 2 ** 20 - 20), Buffer.from(text)]),
      );
      expect(scanFile(file).join(), name).toContain(what);
    }
    // a library that only names the PEM header, and ordinary text, are not secrets
    expect(scanFile(put(path.join(dir, 'lib'), '-----BEGIN PRIVATE KEY-----'))).toEqual([]);
    expect(
      scanFile(put(path.join(dir, 'doc'), 'The sharp library, v8.18.8. AKIA is a prefix.')),
    ).toEqual([]);
    // the build machine's own path, by literal
    expect(
      scanFile(put(path.join(dir, 'leak'), 'at /home/runner/work/x'), ['/home/runner/work']),
    ).toEqual(['"/home/runner/work"']);
    expect(secretProblems(dir, []).length).toBe(7);
  });

  it('measures the longest path and finds the engine folder', () => {
    const app = temp();
    put(path.join(app, 'a', 'b', 'file.txt'), '');
    put(path.join(app, 'Contents/Resources/engine/dist/sidecar.mjs'), '');
    expect(longestPath(app).file).toBe(
      path.join('Contents', 'Resources', 'engine', 'dist', 'sidecar.mjs'),
    );
    expect(findEngine(app)).toBe(path.join(app, 'Contents', 'Resources', 'engine'));
    expect(() => findEngine(temp())).toThrow(/no engine folder/);
    // macOS's own bundles are named after the app twice, and no Windows install has them
    const helper = path.join('Contents', 'Frameworks', `${'A long name '.repeat(9)}.app`);
    fs.mkdirSync(path.join(app, helper), { recursive: true });
    fs.writeFileSync(path.join(app, helper, 'x'), '');
    expect(longestPath(app).file).not.toContain('Frameworks');
    expect(PATH_LIMIT).toBeLessThan(260);
  });

  it('knows the three entitlements no executable may carry', () => {
    expect([...FORBIDDEN_ENTITLEMENTS].sort()).toEqual([
      'com.apple.security.cs.allow-dyld-environment-variables',
      'com.apple.security.cs.disable-library-validation',
      'com.apple.security.get-task-allow',
    ]);
  });
});

describe('package-smoke: nothing is written into the package', () => {
  it('names a new, changed and removed file', () => {
    const dir = temp();
    put(path.join(dir, 'a'), '1');
    put(path.join(dir, 'b'), '1');
    const before = treeHashes(dir);
    expect(treeDifferences(before, treeHashes(dir))).toEqual([]);
    fs.writeFileSync(path.join(dir, 'a'), '2');
    fs.rmSync(path.join(dir, 'b'));
    put(path.join(dir, 'sub', 'c'), '3');
    expect(treeDifferences(before, treeHashes(dir)).sort()).toEqual([
      'changed: a',
      'gone: b',
      'new: sub/c',
    ]);
  });
});
