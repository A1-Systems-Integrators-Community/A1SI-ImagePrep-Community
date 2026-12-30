// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The seam for what a module adds to the shell: the names the preload is given, and what is compiled in. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { preloadArguments, type AddedCall } from '../../src/modules';

const run: AddedCall['run'] = async () => ({ kind: 'done' });

describe('preloadArguments', () => {
  it('hands over names alone, and nothing when there is nothing', () => {
    expect(preloadArguments({})).toEqual([]);
    expect(
      preloadArguments({
        calls: { importSketch: { run }, dropSketch: { dropped: true, run } },
        views: [{ label: 'Sketches', command: 'go-sketches' }],
      }),
    ).toEqual([
      '--imageprep-calls=importSketch,dropSketch',
      '--imageprep-drops=dropSketch',
      '--imageprep-commands=go-sketches',
    ]);
  });

  it('refuses a name that is more than a name', () => {
    for (const name of ['a', 'x,y', 'import sketch', '--flag', 'imports-sketch', '__proto__x']) {
      expect(() => preloadArguments({ calls: { [name]: { run } } }), name).toThrow();
    }
    expect(() => preloadArguments({ views: [{ label: 'X', command: 'go x' }] })).toThrow();
  });
});

interface Tool {
  moduleFolder(src: string): string | null;
  generate(src: string): string;
  overlay(shell: string): void;
}
const TOOL = pathToFileURL(path.resolve(__dirname, '../../tools/modules.mjs')).href;

describe('tools/modules.mjs', () => {
  let tool: Tool;
  let shell: string;
  let src: string;
  const add = (...parts: string[]) => put('', ...parts);
  const put = (text: string, ...parts: string[]) => {
    const file = path.join(shell, ...parts);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };

  beforeEach(async () => {
    tool = (await import(TOOL)) as Tool;
    shell = mkdtempSync(path.join(tmpdir(), 'imageprep-modules-'));
    src = path.join(shell, 'src');
    add('src', 'main.ts');
    add('src', 'bridge', 'channels.ts');
  });
  afterEach(() => rmSync(shell, { recursive: true, force: true }));

  it('writes nothing to compile in where no folder has a module.ts', () => {
    expect(tool.moduleFolder(src)).toBeNull();
    expect(tool.generate(src)).toContain('export const shellModule: ShellModule = {};');
  });

  it('writes a static import of the folder that has one', () => {
    add('src', 'sketch', 'module.ts');
    expect(tool.moduleFolder(src)).toBe('sketch');
    expect(tool.generate(src)).toContain("export { shellModule } from './sketch/module';");
  });

  it('refuses a second one', () => {
    add('src', 'sketch', 'module.ts');
    add('src', 'paint', 'module.ts');
    expect(() => tool.generate(src)).toThrow('the shell takes one module: paint, sketch');
  });

  it('lays a module’s build files over the shell’s, by the same path', () => {
    const built = (...parts: string[]) => path.join(shell, 'build.generated', ...parts);
    put('ours', 'build', 'icons', 'pen.txt');
    put('ours', 'build', 'paper.txt');
    tool.overlay(shell);
    expect(readFileSync(built('icons', 'pen.txt'), 'utf8')).toBe('ours');
    // Files of no module are files like any other
    put('theirs', 'build', 'sketch', 'icons', 'pen.txt');
    tool.overlay(shell);
    expect(readFileSync(built('icons', 'pen.txt'), 'utf8')).toBe('ours');
    add('src', 'sketch', 'module.ts');
    put('theirs', 'build', 'sketch', 'icons', 'ink.txt');
    tool.overlay(shell);
    expect(readFileSync(built('icons', 'pen.txt'), 'utf8')).toBe('theirs');
    expect(readFileSync(built('icons', 'ink.txt'), 'utf8')).toBe('theirs');
    expect(readFileSync(built('paper.txt'), 'utf8')).toBe('ours');
    expect(existsSync(built('sketch'))).toBe(false);
    // Made afresh, and the sources are as they were
    rmSync(path.join(shell, 'build', 'sketch', 'icons', 'ink.txt'));
    tool.overlay(shell);
    expect(existsSync(built('icons', 'ink.txt'))).toBe(false);
    expect(readFileSync(path.join(shell, 'build', 'icons', 'pen.txt'), 'utf8')).toBe('ours');
  });
});
