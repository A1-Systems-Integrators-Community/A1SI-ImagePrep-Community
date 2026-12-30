// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript tooling, no declarations
import { moduleHooks } from '../tools/module-hooks.mjs';
import {
  HOST_FILE,
  PROJECT_FILE,
  WORKER_FILE,
  check,
  generate,
  packageRoots,
  presentModules,
  workspacePackages,
  // @ts-expect-error plain JavaScript tooling, no declarations
} from '../tools/modules.mjs';

const engine = path.resolve(import.meta.dirname, '..');

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
/** An engine folder with the sidecar's package and these: `<folder>/<name>` -> what its manifest says it is (null: nothing). */
function tree(packages: Record<string, object | null>): string {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'engine-modules-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'packages', 'sidecar', 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'packages', 'sidecar', 'package.json'), '{}');
  for (const [dir, imageprep] of Object.entries(packages)) add(root, dir, imageprep);
  return root;
}
function add(root: string, dir: string, imageprep: object | null): void {
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  const manifest = imageprep ? { imageprep } : {};
  fs.writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify(manifest));
}
const names = (list: { name: string }[]) => list.map((m) => m.name);

describe('the modules of a build (tools/modules.mjs)', () => {
  it('has its generated files in step with the disk (the test setup writes them)', () => {
    expect(check(engine)).toEqual([]);
  });

  it('compiles in what a manifest says is a module, by name, and only the parts it has', () => {
    const root = tree({
      'more/beta': { host: true },
      'more/a-one': { host: true, worker: true },
      'more/notes': null, // a package that is no module
      'node_modules/dep': { host: true },
    });
    fs.mkdirSync(path.join(root, 'more', 'empty')); // a folder without a manifest
    expect(names(presentModules(root))).toEqual(['a-one', 'beta']);
    expect(names(workspacePackages(root))).toEqual(['sidecar', 'a-one', 'beta']);
    expect(packageRoots(root)).toEqual(['packages', 'more']);
    const files = generate(root);
    const host = files[HOST_FILE];
    expect(host).toContain("import { hostModule as aOneHost } from '@imageprep/a-one';");
    expect(host).toContain('HOST_MODULES: readonly HostModule[] = [aOneHost, betaHost]');
    const worker = files[WORKER_FILE];
    expect(worker).toContain('WORKER_MODULES: readonly PipelineModule[] = [aOneWorker]');
    expect(worker).not.toContain('beta');
    expect(JSON.parse(files[PROJECT_FILE]).include).toEqual([
      '.',
      '../../../more/a-one/src',
      '../../../more/beta/src',
    ]);
  });

  it('writes empty lists when there is none, and --check fails on a stale file', () => {
    const root = tree({});
    const files = generate(root);
    expect(files[HOST_FILE]).toContain('HOST_MODULES: readonly HostModule[] = []');
    expect(files[WORKER_FILE]).toContain('WORKER_MODULES: readonly PipelineModule[] = []');
    expect(packageRoots(root)).toEqual(['packages']);
    expect(check(root).join('\n')).toMatch(/modules.host.generated.ts is not what/);
    for (const [file, text] of Object.entries(files))
      fs.writeFileSync(path.join(root, file), text as string);
    expect(check(root)).toEqual([]);
    fs.appendFileSync(path.join(root, HOST_FILE), '// edited\n');
    expect(check(root)).toHaveLength(1);
  });

  it('refuses two modules of one name', () => {
    const root = tree({ 'more/one': { host: true }, 'other/one': { worker: true } });
    expect(() => presentModules(root)).toThrow(/one is there twice/);
  });

  it('writes the files and checks them from the command line', () => {
    const root = tree({ 'more/one': { host: true, worker: true } });
    const tool = path.join(root, 'tools', 'modules.mjs');
    fs.mkdirSync(path.dirname(tool));
    fs.copyFileSync(path.join(engine, 'tools', 'modules.mjs'), tool);
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
    expect(() => run('--check')).toThrow();
    expect(run()).toMatch(/wrote the generated files \(one\)/);
    expect(run('--check')).toMatch(/match the disk \(one\)/);
  });
});

describe('what a module adds to the package (tools/module-hooks.mjs)', () => {
  it('is its tools/package.mjs, by name; a module without one adds nothing', async () => {
    const root = tree({
      'more/two': { host: true },
      'more/one': { host: true },
      'more/plain': { host: true },
    });
    for (const name of ['one', 'two']) {
      fs.mkdirSync(path.join(root, 'more', name, 'tools'));
      fs.writeFileSync(
        path.join(root, 'more', name, 'tools', 'package.mjs'),
        `export default { requiredFiles: () => ['${name}.bin'] };\n`,
      );
    }
    const hooks = (await moduleHooks(root)) as { id: string; requiredFiles: () => string[] }[];
    expect(hooks.map((hook) => [hook.id, hook.requiredFiles()])).toEqual([
      ['one', ['one.bin']],
      ['two', ['two.bin']],
    ]);
    expect(await moduleHooks(tree({}))).toEqual([]);
  });
});
