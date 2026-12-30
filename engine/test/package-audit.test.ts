// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The audit's checks, each against a deliberately bad package: a check that cannot fail
// is not a check. The platform tools (codesign, dpkg, ldd) are replaced by fakes so every check runs on every OS.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MACHO_MAGICS,
  audit,
  debIdentityProblems,
  desktopEntryProblems,
  fuseProblems,
  FUSES,
  IDENTITY,
  leakForms,
  linkProblems,
  linuxProblems,
  ownerProblems,
  macIdentityProblems,
  macProblems,
  macTypeProblems,
  mimeProblems,
  windowsTypeProblems,
  windowsTypes,
  scanFile,
  requiredFiles,
  // @ts-expect-error plain JavaScript tooling, no declarations
} from '../tools/package-audit.mjs';
// @ts-expect-error plain JavaScript tooling, no declarations
import { workspacePackages } from '../tools/modules.mjs';
// @ts-expect-error plain JavaScript tooling, no declarations
import { indexTitle, report } from '../tools/package-launch.mjs';

const require = createRequire(import.meta.url);
const own = IDENTITY as {
  [field in 'name' | 'appId' | 'linuxName' | 'windowsFileType' | 'macFileRank']: string;
};
const dirs: string[] = [];
const temp = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'package-audit-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const put = (file: string, data: string | Buffer): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
};

describe('Mach-O detection', () => {
  it('knows the same magic numbers as the macOS signing hook, 64-bit fat binaries included', () => {
    const hook = require('../../desktop/build/after-pack.cjs') as { MAGIC: number[] };
    expect([...MACHO_MAGICS].sort()).toEqual([...hook.MAGIC].sort());
    expect(MACHO_MAGICS).toContain(0xcafebabf);
    expect(MACHO_MAGICS).toContain(0xbfbafeca);
  });

  it('finds a forbidden entitlement and a signature that does not verify, in a fat 64-bit file', () => {
    const app = temp();
    const engine = path.join(app, 'engine');
    const fat = Buffer.from([0xca, 0xfe, 0xba, 0xbf, 0, 0, 0, 0]);
    put(path.join(engine, 'dist', 'sidecar.mjs'), 'x');
    put(path.join(engine, 'node', 'node'), fat);
    put(path.join(app, 'other'), Buffer.from([0xcf, 0xfa, 0xed, 0xfe]));
    const bad = macProblems(app, engine, {
      entitlements: (file: string) =>
        file.endsWith('node') ? ['com.apple.security.cs.disable-library-validation'] : [],
      verifies: () => false,
    });
    expect(bad).toEqual([
      path.join('engine', 'node', 'node') + ': com.apple.security.cs.disable-library-validation',
      path.join('engine', 'node', 'node') + ': signature does not verify',
    ]);
    expect(
      macProblems(app, engine, {
        entitlements: () => ['com.apple.security.cs.allow-jit'],
        verifies: () => true,
      }),
    ).toEqual([]);
  });
});

describe('secrets and strings that must not ship', () => {
  it('finds the build machine path as written in a JSON string, with the other slash, and in UTF-16', () => {
    const dir = temp();
    const windows = 'D:\\a\\A1SI-ImagePrep-Community\\A1SI-ImagePrep-Community';
    expect([...leakForms(windows).values()].length).toBeGreaterThan(4);
    put(path.join(dir, 'plain'), `x ${windows} y`);
    put(path.join(dir, 'json'), `{"p": "${windows.replaceAll('\\', '\\\\')}"}`);
    put(path.join(dir, 'slash'), `at ${windows.replaceAll('\\', '/')}/engine`);
    put(path.join(dir, 'wide'), Buffer.from(`pad ${windows}`, 'utf16le'));
    put(path.join(dir, 'clean'), 'nothing here');
    const hit = (name: string) => scanFile(path.join(dir, name), [windows]);
    expect(hit('plain')).toEqual([`"${windows}"`]);
    expect(hit('json')).toEqual([`"${windows}"`]);
    expect(hit('slash')).toEqual([`"${windows}"`]);
    expect(hit('wide')).toEqual([`"${windows}" (UTF-16)`]);
    expect(hit('clean')).toEqual([]);
  });
});

describe('Electron’s fuses', () => {
  const builder = require('../../desktop/electron-builder.cjs') as {
    electronFuses: Record<string, boolean>;
  };
  /** A binary with these fuses in it, as Electron lays them out. */
  const binary = (fuses: string, version = 1) =>
    Buffer.concat([
      Buffer.from('\x7fELF…code…dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'latin1'),
      Buffer.from([version, fuses.length]),
      Buffer.from(`${fuses}\0\0`, 'latin1'),
    ]);

  it('are what electron-builder was asked for', () => {
    for (const [, fuse, wanted] of FUSES as [number, string, boolean][])
      expect(builder.electronFuses[fuse], fuse).toBe(wanted);
  });

  it('pass as flipped, in each architecture of a binary', () => {
    const app = temp();
    put(path.join(app, 'app'), Buffer.concat([binary('000011001'), binary('000011001')]));
    expect(fuseProblems(app, 1)).toEqual([]);
  });

  it('fail when one is as Electron ships it, in a second architecture too', () => {
    const app = temp();
    put(path.join(app, 'app'), Buffer.concat([binary('000011001'), binary('100001001')]));
    expect(fuseProblems(app, 1)).toEqual([
      'app: runAsNode is on',
      'app: enableEmbeddedAsarIntegrityValidation is off',
    ]);
  });

  it('fail when they can’t be read: none at all, or another version', () => {
    const app = temp();
    put(path.join(app, 'app'), 'no fuses here');
    expect(fuseProblems(app, 1)).toEqual(['no Electron binary with fuses']);
    put(path.join(app, 'app'), binary('000011001', 2));
    expect(fuseProblems(app, 1)).toEqual(['app: fuses of version 2, which nobody reads']);
  });
});

describe('what the app opens', () => {
  const { mac, linux } = require('../../desktop/electron-builder.cjs') as {
    mac: { extendInfo: Record<string, object[]> };
    linux: { executableName: string };
  };

  it('is an exported library, as electron-builder is asked to say it', () => {
    expect(macTypeProblems(mac.extendInfo)).toEqual([]);
  });

  it.each([
    ['nothing', {}],
    ['a web address', { ...mac.extendInfo, CFBundleURLTypes: [{}] }],
    [
      'pictures too',
      {
        ...mac.extendInfo,
        CFBundleDocumentTypes: [
          ...mac.extendInfo.CFBundleDocumentTypes!,
          { LSItemContentTypes: ['public.image'] },
        ],
      },
    ],
    [
      'an archive, which others would then open',
      {
        ...mac.extendInfo,
        UTExportedTypeDeclarations: [
          {
            ...mac.extendInfo.UTExportedTypeDeclarations![0],
            UTTypeConformsTo: ['public.zip-archive'],
          },
        ],
      },
    ],
  ])('fails on macOS for %s', (_name, info) => {
    expect(macTypeProblems(info)).not.toEqual([]);
  });

  const entry = (exec: string, mime: string) =>
    `[Desktop Entry]\nName=${own.name}\nExec=${exec}\nTerminal=false\nMimeType=${mime}\n`;
  const mimeType = 'application/x-imageprep-library;';

  it('is one file on Linux, with no switch', () => {
    const app = `"/opt/${own.name}/${linux.executableName}"`;
    expect(desktopEntryProblems(entry(`${app} %f`, mimeType))).toEqual([]);
    for (const bad of [`${app} --no-sandbox %f`, `${app} %U`, app])
      expect(desktopEntryProblems(entry(bad, mimeType)), bad).toHaveLength(1);
    const mime = (type: string, glob: string) =>
      `<mime-info><mime-type type="${type}"><glob pattern="${glob}"/></mime-type></mime-info>`;
    expect(mimeProblems(mime('application/x-imageprep-library', '*.imageprep'))).toEqual([]);
    expect(mimeProblems(mime('application/x-imageprep-library', '*.zip'))).toHaveLength(1);
    expect(mimeProblems('')).toHaveLength(1);
    const more = `${mimeType}x-scheme-handler/imageprep;`;
    expect(desktopEntryProblems(entry(`${app} %f`, more))).toHaveLength(1);
  });

  it('is on Windows the class its installer made, opened with the file alone', () => {
    const program = `C:\\Apps\\${own.name}.exe`;
    const keys: Record<string, string> = {
      'HKCU\\Software\\Classes\\.imageprep': own.windowsFileType,
      [`HKCU\\Software\\Classes\\${own.windowsFileType}\\shell\\open\\command`]: `"${program}" "%1"`,
    };
    const found = windowsTypes((key: string) => keys[key] ?? null);
    expect(windowsTypeProblems(found, program)).toEqual([]);
    expect(windowsTypeProblems(found, program.replace('Apps', 'Other'))).toHaveLength(1);
    expect(windowsTypeProblems(found, 'C:\\Apps\\Another.exe')).toHaveLength(2);
    expect(
      windowsTypeProblems(
        windowsTypes(() => null),
        program,
      ),
    ).toHaveLength(2);
  });
});

describe('who the package says the app is', () => {
  it('is on macOS what build/identity.json says, in every place', () => {
    const info = {
      CFBundleIdentifier: own.appId,
      CFBundleName: own.name,
      CFBundleDisplayName: own.name,
      CFBundleDocumentTypes: [{ LSHandlerRank: own.macFileRank }],
    };
    expect(macIdentityProblems(info)).toEqual([]);
    for (const field of Object.keys(info))
      expect(macIdentityProblems({ ...info, [field]: 'another' }), field).toHaveLength(1);
    expect(macIdentityProblems({})).toHaveLength(4);
  });

  it('is on Linux the package’s name, and its launcher’s name, window and program', () => {
    const launcher = (name: string, id: string) =>
      `[Desktop Entry]\nName=${name}\nExec="/opt/${name}/${id}" %f\nStartupWMClass=${id}\n`;
    const { name, linuxName } = own;
    expect(debIdentityProblems(linuxName, launcher(name, linuxName))).toEqual([]);
    expect(debIdentityProblems('another', launcher(name, linuxName))).toEqual([
      'its package is another',
    ]);
    expect(debIdentityProblems(linuxName, launcher(name, 'another'))).toHaveLength(2);
    expect(debIdentityProblems(linuxName, launcher('Another', linuxName))).toHaveLength(2);
  });
});

describe('links', () => {
  it('flags a link out of the package and a link to nothing, and accepts one inside', () => {
    const outside = temp();
    put(path.join(outside, 'secret.txt'), 'x');
    const app = temp();
    put(path.join(app, 'real', 'file'), 'x');
    fs.symlinkSync(path.join(app, 'real'), path.join(app, 'inside'), 'dir');
    expect(linkProblems(app)).toEqual([]);
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(app, 'out'));
    fs.symlinkSync(path.join(app, 'missing'), path.join(app, 'dangling'));
    const problems: string[] = linkProblems(app);
    expect(problems.some((p) => p.startsWith('out: a link out of the package'))).toBe(true);
    expect(problems).toContain('dangling: a link to nothing');
    expect(problems.some((p) => p.startsWith('inside'))).toBe(false);
  });
});

describe('the minimal Debian check', () => {
  const engine = '/pkg/engine';
  const fake = (over: Record<string, unknown> = {}) => ({
    libraries: () =>
      new Map([
        ['/lib/libc.so.6', 'node/node'],
        ['/lib/libfancy.so.1', 'node_modules/x.node'],
        ['/lib/libvendor.so.1', 'node_modules/y.node'],
        ['/lib/libgone.so.1', 'node/node (not found)'],
        ['/lib/libdepends.so.1', 'node_modules/z.node'],
      ]),
    depends: () => ['libdepends1'],
    owner: (file: string) =>
      ({
        '/lib/libc.so.6': 'libc6',
        '/lib/libfancy.so.1': 'libfancy1',
        '/lib/libdepends.so.1': 'libdepends1',
      })[file] ?? null,
    priority: (pkg: string) =>
      ({ libc6: 'required yes', libfancy1: 'optional no', libdepends1: 'optional no' })[pkg],
    ...over,
  });

  it('fails a library that is not found, one in no dpkg package, and one an optional package supplies', () => {
    const problems: string[] = linuxProblems(engine, 'x.deb', fake());
    expect(problems).toEqual(
      [
        '/lib/libgone.so.1: node/node (not found)',
        'libvendor.so.1 is needed by node_modules/y.node and belongs to no dpkg package: it cannot be judged',
        "libfancy.so.1 (libfancy1, optional no) is needed by node_modules/x.node and is not in the .deb's Depends",
      ].sort((a, b) => problems.indexOf(a) - problems.indexOf(b)),
    );
    expect(problems).toHaveLength(3);
  });

  it('passes libraries of essential packages and of the .deb Depends', () => {
    const only = fake({
      libraries: () =>
        new Map([
          ['/lib/libc.so.6', 'node/node'],
          ['/lib/libdepends.so.1', 'z.node'],
        ]),
    });
    expect(linuxProblems(engine, 'x.deb', only)).toEqual([]);
  });
});

describe("the .deb's file owners", () => {
  const list = (...lines: string[]) => ({ contents: () => lines.join('\n') + '\n' });
  const line = (mode: string, owner: string, file: string) =>
    `${mode} ${owner}        12 2026-12-28 10:00 ./opt/${file}`;

  it('passes root’s files that only root writes, links included', () => {
    const tools = list(
      line('drwxr-xr-x', 'root/root', ''),
      line('-rwxr-xr-x', 'root/root', `app/${own.linuxName}`),
      line('-rw-r--r--', '0/0', 'app/a file with spaces.txt'),
      line('lrwxrwxrwx', 'root/root', 'app/link -> target'),
    );
    expect(ownerProblems('x.deb', tools)).toEqual([]);
  });

  it('fails another owner, a file others can write, and a line it cannot read', () => {
    const tools = list(
      line('-rw-r--r--', 'runner/docker', 'app/built'),
      line('-rw-rw-r--', 'root/root', 'app/group'),
      line('drwxr-xrwx', 'root/root', 'app/open/'),
      'something else',
    );
    expect(ownerProblems('x.deb', tools)).toEqual([
      './opt/app/built belongs to runner/docker',
      './opt/app/group is writable by others than root (rw-rw-r--)',
      './opt/app/open/ is writable by others than root (rwxr-xrwx)',
      'cannot be read: something else',
    ]);
  });

  it('fails a .deb that lists nothing', () => {
    expect(ownerProblems('x.deb', { contents: () => '' })).toEqual(['the .deb lists no files']);
  });
});

describe('a whole bad package', () => {
  it('fails the audit on Python, a secret, a leak and a link together', () => {
    const outside = temp();
    put(path.join(outside, 'target'), 'x');
    const app = temp();
    put(path.join(app, 'resources', 'engine', 'dist', 'sidecar.mjs'), 'node --dev-test-port');
    put(path.join(app, 'resources', 'python3.13'), '');
    put(path.join(app, 'resources', 'leak.txt'), '/build/machine/path');
    fs.symlinkSync(path.join(outside, 'target'), path.join(app, 'resources', 'link'));
    const lines: string[] = [];
    const failures: string[] = audit({
      app,
      engine: path.join(app, 'resources', 'engine'),
      leaks: ['/build/machine/path'],
      log: (line: string) => lines.push(line),
    });
    expect(failures).toEqual(
      expect.arrayContaining([
        'the natives, models and workers are real files beside the bundle',
        'no Python, torch, OpenCV, source map or development file',
        'no secret, key or build-machine path in any file',
        'no link points out of the package',
      ]),
    );
  });
});

describe('modules and the package', () => {
  const engineOf = (files: string[]) => {
    const app = temp();
    const engine = path.join(app, 'resources', 'engine');
    put(path.join(engine, 'dist', 'sidecar.mjs'), 'x');
    for (const file of files) put(path.join(engine, file), 'x');
    return { app, engine };
  };
  it('requires every worker the build bundles', () => {
    const packages = workspacePackages() as { name: string; dir: string }[];
    const workers = packages.flatMap(({ name, dir }) => {
      const entries = path.join(dir, 'src', 'worker');
      if (!fs.existsSync(entries)) return [];
      return fs
        .readdirSync(entries)
        .filter((f) => f.endsWith('.ts'))
        .map((f) => `dist/workers/${name}-${path.basename(f, '.ts')}.mjs`);
    });
    expect(workers).toContain('dist/workers/sidecar-pipeline.mjs');
    expect(requiredFiles()).toEqual(expect.arrayContaining(workers));
  });

  const FILES = 'the natives, models and workers are real files beside the bundle';

  it("requires a module's files and runs its checks", () => {
    const hook = {
      requiredFiles: () => ['dist/owed.bin'],
      audit: ({ check }: { check: (name: string, problems: string[]) => void }) =>
        check("the module's own check", ['bad']),
    };
    const { app, engine } = engineOf([]);
    const held: string[] = audit({ app, engine, hooks: [hook], log: () => undefined });
    expect(held).toContain("the module's own check");
    expect(requiredFiles([hook])).toEqual([...requiredFiles([]), 'dist/owed.bin']);
    const none: string[] = audit({ app, engine, hooks: [], log: () => undefined });
    expect(none).toContain(FILES);
    expect(none).not.toContain("the module's own check");
  });
});

describe('package-launch', () => {
  it('reads the built UI title and reports each verdict', () => {
    const dir = temp();
    expect(
      indexTitle(put(path.join(dir, 'index.html'), '<head><title> The App </title></head>')),
    ).toBe('The App');
    expect(indexTitle(put(path.join(dir, 'none.html'), '<head></head>'))).toBeNull();
    const lines: string[] = [];
    const good = { ready: true, ui: true, sidecars: 1, leftBehind: [], log: '' };
    expect(report(good, (l: string) => lines.push(l))).toBe(0);
    expect(lines.every((l) => l.startsWith('PASS'))).toBe(true);
    const bad = { ready: true, ui: false, sidecars: 2, leftBehind: [7], log: 'tail' };
    expect(report(bad, () => undefined)).toBe(3);
  });
});
