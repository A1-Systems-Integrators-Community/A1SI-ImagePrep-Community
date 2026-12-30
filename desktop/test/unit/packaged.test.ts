// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** Where a packaged app finds its engine, and what the builder carries. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import builder from '../../electron-builder.json';
import { packagedPaths } from '../../src/packaged';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- the hook is CommonJS for electron-builder
const hook = require('../../build/after-pack.cjs') as {
  signArgs(file: string, identity: string, entitlements: string): string[];
  isMachO(file: string): boolean;
};

describe('packagedPaths', () => {
  it('runs the packaged Node on the bundle, with the data under the profile folder', () => {
    const p = packagedPaths('/r', '/u/data', 'linux', path.posix.join);
    expect(p.uiRoot).toBe('/r/ui');
    expect(p.dataDir).toBe('/u/data');
    expect(p.command).toEqual({
      executable: '/r/engine/node/node',
      args: ['--disable-sigusr1', '/r/engine/dist/sidecar.mjs', '--data-dir', '/u/data'],
    });
  });

  it('uses node.exe on Windows', () => {
    const p = packagedPaths('/r', '/u/data', 'win32', path.posix.join);
    expect(p.command.executable).toBe('/r/engine/node/node.exe');
  });
});

describe('the builder config carries the engine and the UI, outside the asar', () => {
  it('copies the staged engine, its natives and the built frontend to resources', () => {
    const to = builder.extraResources.map((r) => r.to).sort();
    expect(to).toEqual(['engine', 'engine/node_modules', 'icons', 'terms.json', 'terms.txt', 'ui']);
    // node_modules needs its own entry: electron-builder drops one inside a copied folder
    expect(builder.extraResources.find((r) => r.to === 'engine/node_modules')?.from).toBe(
      'engine-stage/node_modules',
    );
    expect(builder.asar).toBe(true);
    // Linux ships the .deb only
    expect(builder.linux.target).toEqual(['deb']);
    expect(builder.afterPack).toBe('build.generated/after-pack.cjs');
  });

  it('signs with entitlements that leave out the three that would open the process to others', () => {
    const plist = readFileSync(
      path.resolve(__dirname, '../../build/entitlements.mac.plist'),
      'utf8',
    );
    const keys = [...plist.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<key>([^<]+)<\/key>/g)].map(
      (m) => m[1],
    );
    expect(keys.sort()).toEqual([
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
    ]);
    expect(builder.mac.entitlements).toBe('build.generated/entitlements.mac.plist');
    expect(builder.mac.entitlementsInherit).toBe('build.generated/entitlements.mac.plist');
    expect(builder.mac.hardenedRuntime).toBe(true);
  });
});

describe('the macOS afterPack hook', () => {
  it('signs ad hoc without the hardened runtime, and with our identity with it', () => {
    expect(hook.signArgs('/x/node', '-', '/e.plist')).toEqual([
      '--force',
      '--sign',
      '-',
      '/x/node',
    ]);
    expect(hook.signArgs('/x/node', 'Developer ID', '/e.plist')).toEqual([
      '--force',
      '--sign',
      'Developer ID',
      '--options',
      'runtime',
      '--timestamp',
      '--entitlements',
      '/e.plist',
      '/x/node',
    ]);
    // an addon or a dylib takes no entitlements of its own
    expect(hook.signArgs('/x/sharp.node', 'Developer ID', '/e.plist')).not.toContain(
      '--entitlements',
    );
    expect(hook.signArgs('/x/libvips.dylib', 'Developer ID', '/e.plist')).not.toContain(
      '--entitlements',
    );
  });

  it('knows a Mach-O file by its magic number', () => {
    expect(hook.isMachO(process.execPath)).toBe(process.platform === 'darwin');
    expect(hook.isMachO(path.resolve(__dirname, '../../package.json'))).toBe(false);
  });
});
