// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** Who the app is: `build/identity.json` alone says it, and everything that shows or registers it reads it there. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pkg from '../../package.json';
import { APP_ID, APP_NAME, DEV_DATA_FOLDER } from '../../src/branding';
import { termsPage } from '../../src/terms';
import { identity, overlay } from '../../tools/modules.mjs';
import { builder } from './builder';

const repo = path.resolve(__dirname, '../../..');
const own = identity();

describe('the identity', () => {
  it('is what the shell is compiled with', () => {
    expect([APP_NAME, APP_ID]).toEqual([own.name, own.appId]);
    // The development engine's data is sealed with a key the system keeps by the app's name
    expect(DEV_DATA_FOLDER).toContain(own.linuxName);
  });

  it('is what the installers and the package’s own manifest carry', () => {
    expect(builder.appId).toBe(own.appId);
    expect(builder.productName).toBe(own.name);
    expect(builder.nsis.shortcutName).toBe(own.name);
    expect(builder.nsis.uninstallDisplayName).toBe(own.name);
    expect(builder.linux.executableName).toBe(own.linuxName);
    expect(builder.linux.desktop.entry.Name).toBe(own.name);
    expect(builder.dmg.title).toBe(`${own.name} \${version}`);
    // `name` is the .deb's: two packages of one name replace each other. Electron takes its data folder and its keychain
    // entry from `productName`, and what its windows belong to on Linux from `desktopName`.
    expect(builder.extraMetadata).toMatchObject({
      name: own.linuxName,
      productName: own.name,
      desktopName: `${own.linuxName}.desktop`,
    });
    for (const field of ['productName', 'desktopName']) expect(pkg).not.toHaveProperty(field);
  });

  it('gives Windows a class of file of its own, so that uninstalling one app leaves another’s', () => {
    expect(builder.win.fileAssociations.map((type) => type.name)).toEqual([own.windowsFileType]);
  });

  it('shares the file type itself: its identifier, its ending and its words', () => {
    const [type] = builder.mac.extendInfo.UTExportedTypeDeclarations;
    expect(type.UTTypeIdentifier).toBe('com.a1si.imageprep.library');
    const [opens] = builder.mac.extendInfo.CFBundleDocumentTypes;
    expect(opens.LSHandlerRank).toBe(own.macFileRank);
    expect(builder.linux.fileAssociations[0].mimeType).toBe('application/x-imageprep-library');
  });

  it('stands over the license, in the installers and in the window that shows it', () => {
    const read = (file: string) =>
      readFileSync(path.join(repo, 'desktop', 'build.generated', file), 'utf8');
    expect(read('terms.txt').split('\n')[0]).toBe(`${own.name} - LICENSE`);
    const words = JSON.parse(read('terms.json')) as Parameters<typeof termsPage>[1];
    expect(words.title).toBe(`${own.name} license`);
    expect(termsPage('Text', words)).toContain(`<h1>${own.name}</h1>`);
    for (const file of ['terms.txt', 'terms.json']) expect(read(file)).not.toContain('{{');
  });
});

describe('a module’s identity', () => {
  let shell: string;
  const put = (text: string, ...parts: string[]) => {
    const file = path.join(shell, ...parts);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const sketch = {
    ...own,
    name: 'Sketch Pad',
    appId: 'org.example.sketch',
    linuxName: 'sketch',
    windowsFileType: 'Sketch.Library',
  };

  beforeEach(() => {
    shell = mkdtempSync(path.join(tmpdir(), 'imageprep-identity-'));
    put(JSON.stringify(own), 'build', 'identity.json');
    put('{{name}}: {{shortName}} is free.', 'build', 'terms.txt');
    put('', 'src', 'main.ts');
  });
  afterEach(() => rmSync(shell, { recursive: true, force: true }));

  it('takes the place of the app’s, where a module is compiled in', () => {
    put(JSON.stringify(sketch), 'build', 'sketch', 'identity.json');
    // Files of no module
    expect(identity(shell)).toEqual(own);
    put('', 'src', 'sketch', 'module.ts');
    expect(identity(shell)).toEqual(sketch);
    overlay(shell);
    const built = (file: string) => readFileSync(path.join(shell, 'build.generated', file), 'utf8');
    expect(JSON.parse(built('identity.json'))).toEqual(sketch);
    expect(built('terms.txt')).toBe('Sketch Pad: ImagePrep is free.');
  });

  it('is the app’s where the module has none', () => {
    put('', 'src', 'sketch', 'module.ts');
    expect(identity(shell)).toEqual(own);
  });

  it('is refused when it lacks a value or has one the system would not take', () => {
    put('', 'src', 'sketch', 'module.ts');
    for (const [field, value] of [
      ['name', undefined],
      ['name', '../elsewhere'],
      ['name', 'Sketch "Pad"'],
      // Windows drops it from a folder's name
      ['name', 'Sketch Pad.'],
      ['appId', 'org example'],
      ['linuxName', 'Sketch Pad'],
      ['windowsFileType', 'Sketch Library'],
      ['windowsFileType', `S${'k'.repeat(39)}`],
      ['macFileRank', 'First'],
    ] as const) {
      put(JSON.stringify({ ...sketch, [field]: value }), 'build', 'sketch', 'identity.json');
      expect(() => identity(shell), `${field}: ${value}`).toThrow(field);
    }
  });

  it('is refused when it takes an id of the app’s: the two would share a data folder or an uninstaller', () => {
    put('', 'src', 'sketch', 'module.ts');
    for (const field of ['name', 'appId', 'linuxName', 'windowsFileType'] as const) {
      const taken = { ...sketch, [field]: own[field] };
      put(JSON.stringify(taken), 'build', 'sketch', 'identity.json');
      expect(() => identity(shell), field).toThrow(`"${field}" is the app's own`);
    }
    // Windows and macOS don't tell the case of a folder's name
    put(JSON.stringify({ ...sketch, name: own.name.toUpperCase() }), 'build/sketch/identity.json');
    expect(() => identity(shell)).toThrow('"name"');
  });

  it('is asked for by its fields’ names alone in the installers’ text', () => {
    put('{{nmae}}', 'build', 'terms.txt');
    expect(() => overlay(shell)).toThrow('{{nmae}}');
  });
});

describe('the rest of the source', () => {
  // The file type is everyone's (`com.a1si.imageprep.library`), so it is written where it is used
  const NAMES = [
    /A1SI\sImagePrep/i,
    /A1SI\.ImagePrep\b/,
    /com\.a1si\.imageprep(?!\.library\b)/,
    /a1si[-]imageprep/,
  ];
  const LEFT_OUT =
    /^(node_modules|dist.*|build\.generated|release|coverage|engine-stage|icons|proofs|test-re.*|\..*|.*\.generated\..*|package-lock\.json)$/;
  const TEXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|html|css|ya?ml|sh|ps1|cmd|py|txt|plist)$/;
  function* files(at: string): Generator<string> {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (LEFT_OUT.test(entry.name)) continue;
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) yield* files(full);
      else if (TEXT.test(entry.name)) yield full;
    }
  }

  it('writes the app’s name and ids nowhere else', () => {
    const places = [
      'desktop',
      'frontend',
      'e2e',
      'scripts',
      'engine/tools',
      'engine/test',
      '.github/workflows',
    ].map((place) => path.join(repo, place));
    const found = [
      ...places.filter((place) => existsSync(place)).flatMap((place) => [...files(place)]),
      path.join(repo, 'Makefile'),
      path.join(repo, 'engine', 'package.json'),
    ]
      .filter((file) => path.basename(file) !== 'identity.json')
      .flatMap((file) =>
        readFileSync(file, 'utf8')
          .split('\n')
          .flatMap((line, at) =>
            NAMES.some((name) => name.test(line))
              ? [`${path.relative(repo, file)}:${at + 1}: ${line.trim()}`]
              : [],
          ),
      );
    expect(found).toEqual([]);
  });
});
