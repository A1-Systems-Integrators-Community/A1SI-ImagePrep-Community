// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it, vi } from 'vitest';
import type { FileKind, LibraryPart } from '@imageprep/library-api';
import {
  checkModules,
  keyDeriver,
  openModules,
  type HostContribution,
  type HostEnv,
  type HostModule,
} from '../src/index.js';

const env = {
  db: {},
  files: {},
  dataDir: '/data',
  installDir: '/shared',
  tempRoot: '/data/tmp',
  distDir: '/dist',
  nodeModules: '/node_modules',
  env: 'desktop',
  pipelineSlots: 1,
  deriveKey: keyDeriver('k'.repeat(40)),
  log: () => {},
} as unknown as HostEnv;

/** A module of these tests: `id` and what it adds. */
const module = (id: string, adds: HostContribution = {}): HostModule => ({ id, open: () => adds });

/** A kind of original with these extensions, and a content type named after the first. */
const kind = (...extensions: string[]) => typed(`image/x${extensions[0]}`, ...extensions);
const typed = (contentType: string, ...extensions: string[]) =>
  ({ contentType, extensions: new Set(extensions) }) as unknown as FileKind;

describe('the modules', () => {
  it('add nothing when there is none', () => {
    const { registerTasks, ...none } = openModules([], env);
    expect(none).toEqual({ routes: [], options: [], systemPresets: [], library: [], images: [] });
    expect(() => registerTasks({} as never)).not.toThrow();
  });

  it('are opened once each, with the host environment, and what they add is gathered in their order', () => {
    const open = vi.fn((_env: HostEnv): HostContribution => ({}));
    const tasks = vi.fn();
    const more = vi.fn();
    const routes = vi.fn();
    const options = { fields: [] };
    const library = { kinds: [kind('.skt', '.sk2')] };
    const source = { isRefusal: () => false } as never;
    const modules = openModules(
      [
        { id: 'quiet', open },
        module('sketch', { tasks, library, images: { source }, systemPresets: [{ name: 'A' }] }),
        module('stamp', {
          tasks: more,
          routes,
          options,
          systemPresets: [{ name: 'B' }, { name: 'C', quality: 1 }],
          library: { kinds: [kind('.stp')] },
        }),
      ],
      env,
    );
    expect(open).toHaveBeenCalledExactlyOnceWith(env);
    expect(modules.routes).toEqual([routes]);
    expect(modules.options).toEqual([options]);
    expect(modules.library[0]).toBe(library);
    expect(modules.library).toHaveLength(2);
    expect(modules.systemPresets.map((p) => p.name)).toEqual(['A', 'B', 'C']);
    // its part in the image tasks goes by the module's id, as its worker half does
    expect(modules.images).toEqual([{ id: 'sketch', source }]);

    expect(tasks).not.toHaveBeenCalled();
    const jobs = {} as never;
    modules.registerTasks(jobs);
    expect(tasks).toHaveBeenCalledExactlyOnceWith(jobs);
    expect(more).toHaveBeenCalledExactlyOnceWith(jobs);
  });

  it('may not have one id twice, which is refused before either is opened', () => {
    const open = vi.fn(() => ({}));
    const twice = [
      { id: 'sketch', open },
      { id: 'sketch', open },
    ];
    expect(() => openModules(twice, env)).toThrow('module sketch is listed twice');
    expect(open).not.toHaveBeenCalled();
  });

  it('may not have two kinds of file with one extension, of two modules or of one', () => {
    const sketch = { library: { kinds: [kind('.skt', '.draw')] } };
    const other = { library: { kinds: [kind('.other'), kind('.draw')] } };
    const refusal = (name: string) => `a module's file extension is taken already: ${name}`;
    expect(() => openModules([module('a', sketch), module('b', other)], env)).toThrow(
      refusal('.draw'),
    );
    const own = { library: { kinds: [kind('.skt'), typed('image/x-other', '.skt')] } };
    expect(() => openModules([module('a', own)], env)).toThrow(refusal('.skt'));
    expect(() =>
      openModules([module('a', sketch), module('b', { library: {} })], env),
    ).not.toThrow();
  });

  it('may not take a file extension, a content type or a picture field of the engine’s', () => {
    const open = (library: LibraryPart) => () => openModules([module('a', { library })], env);
    const taken = (what: string, name: string) => `a module's ${what} is taken already: ${name}`;
    for (const extension of ['.jpg', '.jfif', '.tiff', '.avif'])
      expect(open({ kinds: [kind('.skt', extension)] }), extension).toThrow(
        taken('file extension', extension),
      );
    for (const type of ['image/jpeg', 'image/tiff'])
      expect(open({ kinds: [typed(type, '.skt')] }), type).toThrow(taken('content type', type));
    // of the list, of a deleted picture and of the detail
    for (const field of ['filename', 'purge_at', 'outputs'])
      expect(open({ imageFields: { is_sketch: () => 1, [field]: () => 1 } }), field).toThrow(
        taken('picture field', field),
      );
    expect(open({ kinds: [kind('.skt')], imageFields: { is_sketch: () => 1 } })).not.toThrow();
  });

  it('may not have one content type or one picture field twice', () => {
    const both = (one: LibraryPart, two: LibraryPart) => () =>
      openModules([module('a', { library: one }), module('b', { library: two })], env);
    const type = (extension: string) => ({ kinds: [typed('image/x-draw', extension)] });
    expect(both(type('.skt'), type('.stp'))).toThrow('content type is taken already: image/x-draw');
    const field = { imageFields: { pages: () => 1 } };
    expect(both(field, field)).toThrow('picture field is taken already: pages');
    expect(both(field, { imageFields: { sheets: () => 1 } })).not.toThrow();
  });

  it('may not have a migration that is not named after its module', () => {
    const boards = (id: string): HostModule => ({
      ...module('boards'),
      migrations: [{ id, sql: '' }],
    });
    expect(() => checkModules([boards('boards_0001_tables')])).not.toThrow();
    for (const id of ['0002_tables', 'other_0001_tables', 'boards'])
      expect(() => openModules([boards(id)], env), id).toThrow(
        `migration ${id} is not named after module boards`,
      );
  });
});

describe('a module’s own key', () => {
  it('is 32 bytes, always the same for one install and label, and another for any other', () => {
    const derive = keyDeriver('s'.repeat(40));
    const key = derive('sketch');
    expect(key).toHaveLength(32);
    expect(derive('sketch').equals(key)).toBe(true);
    expect(keyDeriver('s'.repeat(40))('sketch').equals(key)).toBe(true);
    expect(derive('sketches').equals(key)).toBe(false);
    expect(keyDeriver('t'.repeat(40))('sketch').equals(key)).toBe(false);
    // pinned: a change here gives every module another key
    expect(key.toString('hex').slice(0, 12)).toBe('b9ed99a5f92b');
  });

  it('is refused where there is no secret to derive it from', () => {
    expect(() => keyDeriver('')('sketch')).toThrow('no secret key');
  });
});
