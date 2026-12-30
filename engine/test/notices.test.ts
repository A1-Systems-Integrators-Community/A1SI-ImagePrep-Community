// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The notices of the projects whose code or data is inside the engine's own files. The record is in two places, which
// have to agree: a file's header names the holders and the license, and `files` in notices/components.json names the
// file, so that a built application carries the texts. `package-stage.mjs` writes the whole notices file from a real
// package (`ci-package.yml`).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  followedProjects,
  leadingComment,
  readComponents,
  textsOf,
  versionOf,
  // @ts-expect-error plain JavaScript tooling, no declarations
} from '../tools/notices.mjs';
// @ts-expect-error plain JavaScript tooling, no declarations
import { HOLDER, LICENSE_ID, styleOf } from '../../scripts/lib/spdx-header.mjs';

interface Component {
  title: string;
  license: string;
  /** The SPDX ids of what the engine took from it. */
  ids?: string[];
  version?: string;
  textVersion?: string;
  files?: string[];
}

const root = path.resolve(import.meta.dirname, '..');
const extra = (readComponents() as { extra: Record<string, Component> }).extra;
const followed = followedProjects() as string[];
const squeeze = (text: string): string => text.replace(/\s+/g, ' ');

/** The license expression and the other holders' lines of a source file's header. */
function headerOf(file: string): { license: string; others: string[] } {
  const head = fs.readFileSync(path.join(root, file), 'utf8').split('\n\n', 1)[0]!.split('\n');
  const values = (tag: string) =>
    head.filter((l) => l.startsWith(`// ${tag}: `)).map((l) => l.slice(tag.length + 5));
  return {
    license: values('SPDX-License-Identifier')[0] ?? '',
    others: values('SPDX-FileCopyrightText').filter((holder) => holder !== HOLDER),
  };
}

/** The packages' source files, relative to the engine's folder with forward slashes. */
const sources = fs
  .globSync(
    ['packages/*/{src,scripts,dev,test}/**/*.{ts,mjs}', '{tools,test,conformance}/**/*.{ts,mjs}'],
    { cwd: root },
  )
  .map((file) => file.split(path.sep).join('/'))
  .filter((file) => styleOf(`engine/${file}`));

describe('the projects the engine follows', () => {
  it('has a text of the right version for every component', () => {
    for (const [key, entry] of Object.entries(extra))
      expect(textsOf(key, entry.textVersion ?? versionOf(entry)).length, key).toBeGreaterThan(0);
  });

  it('lists the files whose header names another holder, and no others', () => {
    const listed = [...new Set(followed.flatMap((key) => extra[key]!.files!))];
    const headed = sources.filter((file) => {
      const { license, others } = headerOf(file);
      // no header at all: an untracked generated file, or one the header check (`make spdx-check`) refuses
      return others.length > 0 || !['', LICENSE_ID].includes(license);
    });
    // a file that is somebody else's data carries no header of ours (scripts/lib/spdx-header.mjs)
    expect(listed.filter((file) => styleOf(`engine/${file}`)).sort()).toEqual(headed.sort());
    for (const file of listed) expect(fs.existsSync(path.join(root, file)), file).toBe(true);
  });

  it('gives each file the licenses of the projects it follows', () => {
    const files = new Set(followed.flatMap((key) => extra[key]!.files!));
    for (const file of files) {
      if (!styleOf(`engine/${file}`)) continue;
      const has = headerOf(file).license.split(' AND ');
      const projects = followed.filter((key) => extra[key]!.files!.includes(file));
      const allowed = new Set([LICENSE_ID, ...projects.flatMap((key) => extra[key]!.ids!)]);
      expect(
        has.filter((id) => !allowed.has(id)),
        file,
      ).toEqual([]);
      const { others } = headerOf(file);
      for (const key of projects) {
        const ids = extra[key]!.ids!;
        expect(
          ids.some((id) => has.includes(id)),
          `${file}: ${ids.join(' or ')}`,
        ).toBe(true);
        // a project under two licenses (OpenCV): the source file a holder's line comes from says which one it is
        const texts = (textsOf(key, versionOf(extra[key])) as string[]).map(squeeze);
        const bsd = texts.some(
          (text) =>
            /Redistribution'?s? of source code/i.test(text) &&
            others.some((holder) => text.includes(squeeze(holder.replace(/^Copyright: /, '')))),
        );
        if (bsd) expect(has.join(' '), `${file} (${key})`).toMatch(/BSD-[23]-Clause/);
      }
    }
  });

  it('refuses a component with a text missing from the index', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-notices-'));
    try {
      fs.mkdirSync(path.join(dir, 'texts'));
      const entry = { title: 'X', license: 'MIT', version: '1', urls: ['a', 'b'] };
      fs.writeFileSync(
        path.join(dir, 'components.json'),
        JSON.stringify({ libvips: {}, extra: { x: entry } }),
      );
      const index = { x: { version: '1', files: ['a'] } };
      fs.writeFileSync(path.join(dir, 'texts', 'index.json'), JSON.stringify(index));
      expect(() => textsOf('x', '1', [dir])).toThrow('1 of its 2 texts');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ships every copyright line a header names, as its project writes it', () => {
    const files = new Set(followed.flatMap((key) => extra[key]!.files!));
    for (const file of files) {
      if (!styleOf(`engine/${file}`)) continue;
      const texts = followed
        .filter((key) => extra[key]!.files!.includes(file))
        .flatMap((key) => textsOf(key, versionOf(extra[key])) as string[])
        .map(squeeze);
      const { others } = headerOf(file);
      expect(others.length, file).toBeGreaterThan(0);
      for (const holder of others) {
        const pointer = /\(engine\/(notices\/texts\/[^)]+)\)$/.exec(holder);
        if (pointer) expect(fs.existsSync(path.join(root, pointer[1]!)), holder).toBe(true);
        else {
          const line = squeeze(holder.replace(/^Copyright: /, ''));
          expect(
            texts.some((text) => text.includes(line)),
            `${file}: ${holder}`,
          ).toBe(true);
        }
      }
    }
  });
});

describe('leadingComment', () => {
  it('keeps the comments a source file opens with, and nothing after them', () => {
    expect(
      leadingComment('/*M//\n// Copyright (C) 2000\n//M*/\n\n#include "a.hpp"\nint x; // y\n'),
    ).toBe('/*M//\n// Copyright (C) 2000\n//M*/\n');
    expect(leadingComment('// one\n// two\n\n/* three */\n#ifndef A\n')).toBe(
      '// one\n// two\n\n/* three */\n',
    );
    expect(leadingComment('#\n# Copyright (c) 1997\n#\nfrom x import y\n# z\n')).toBe(
      '#\n# Copyright (c) 1997\n#\n',
    );
    expect(leadingComment('int main() {}\n')).toBe('');
  });
});
