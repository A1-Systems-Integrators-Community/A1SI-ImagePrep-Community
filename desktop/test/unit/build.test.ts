// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The dev sidecar's command, and what a packaged build must (not) contain. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ID, DEV_DATA_FOLDER } from '../../src/branding';
import { devPaths } from '../../src/dev/dev-config';
import { builder } from './builder';

describe('dev sidecar', () => {
  it("runs the checkout's pinned Node on the built engine, its data under .dev/", () => {
    // path.join is the host's: the expected values use it too, so the test also runs on the Windows mirror.
    const at = (...parts: string[]): string => path.join('/repo', ...parts);
    const paths = devPaths('/repo', 'linux');
    expect(paths.command).toEqual({
      executable: at('.dev', 'node', 'bin', 'node'),
      args: [
        '--disable-sigusr1',
        at('engine', 'dist', 'sidecar.mjs'),
        '--data-dir',
        at('.dev', DEV_DATA_FOLDER),
      ],
    });
    expect(paths.dataDir).toBe(at('.dev', DEV_DATA_FOLDER));
    expect(devPaths('/repo', 'win32').command.executable).toMatch(/node.node\.exe$/);
  });
});

describe('packaged builds', () => {
  it('flip the fuses', () => {
    expect(builder.electronFuses).toMatchObject({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false,
    });
    expect(builder.asar).toBe(true);
  });

  it('leave the dev mode out and publish nowhere', () => {
    expect(builder.files).toContain('!dist/dev');
    expect(builder.publish).toBeNull();
  });

  it('are known to the system by one name: the installed shortcut’s and the running window’s', () => {
    expect(builder.appId).toBe(APP_ID);
    // Linux: the window belongs to the .desktop file of this name, which the .deb installs
    expect(builder.extraMetadata.desktopName).toBe(`${builder.linux.executableName}.desktop`);
    expect(builder.linux.syncDesktopName).toBe(true);
  });

  it('keep every language of Electron’s, for dates and numbers are written in the person’s', () => {
    expect(builder).not.toHaveProperty('electronLanguages');
  });

  it('never turn the sandbox off', () => {
    const text = readFileSync(path.resolve(__dirname, '../../electron-builder.cjs'), 'utf8');
    expect(text).not.toContain('no-sandbox');
    // Unset, electron-builder adds --no-sandbox to the launcher (the .desktop entry) by default. `%f` is the library opened.
    expect(builder.linux.executableArgs).toEqual(['%f']);
  });

  it('open one kind of file, an exported library, and no web address', () => {
    const info = builder.mac.extendInfo;
    const [type] = info.UTExportedTypeDeclarations;
    expect(info.UTExportedTypeDeclarations).toHaveLength(1);
    // Data and no more: not an archive or a picture, which other apps would then open or show
    expect(type).toMatchObject({
      UTTypeConformsTo: ['public.data'],
      UTTypeTagSpecification: { 'public.filename-extension': ['imageprep'] },
    });
    expect(info.CFBundleDocumentTypes.map((d) => d.LSItemContentTypes)).toEqual([
      [type.UTTypeIdentifier],
    ]);
    for (const { fileAssociations } of [builder.win, builder.linux])
      expect(fileAssociations.map((a) => a.ext)).toEqual(['imageprep']);
    expect(builder).not.toHaveProperty('fileAssociations');
    const text = JSON.stringify(builder);
    for (const never of ['protocols', 'CFBundleURLTypes', 'x-scheme-handler'])
      expect(text).not.toContain(never);
  });

  it('open a library on Windows with the program’s path in quotes: it has spaces', () => {
    const script = readFileSync(path.resolve(__dirname, '../../build/installer.nsh'), 'utf8');
    expect(script).toContain('!macro customInstall');
    expect(script).toContain(String.raw`\shell\open\command" "" '"$appExe" "%1"'`);
  });

  it('start with one instance, the refused switches and the network lockdown, all before ready', () => {
    // main.ts needs a running Electron, so no test runs it: the smoke tests call the same functions, and this holds
    // the calls in place.
    const source = readFileSync(path.resolve(__dirname, '../../src/main.ts'), 'utf8');
    const ready = source.indexOf('.whenReady()');
    for (const call of [
      'refusedSwitch((name) => app.commandLine.hasSwitch(name))',
      'for (const [name, value] of offlineSwitches(dev)) app.commandLine.appendSwitch(name, value);',
      "app.on('open-file',",
      'holdSingleInstance(app,',
      'app.enableSandbox();',
      // Before the Terms: Electron's own menu has links to its website
      'Menu.setApplicationMenu(null);',
      'app.setAppUserModelId(APP_ID);',
      "process.on(\n    'uncaughtException',",
      "process.on('unhandledRejection',",
    ]) {
      expect(source.indexOf(call), call).toBeGreaterThan(-1);
      expect(source.indexOf(call), call).toBeLessThan(ready);
    }
  });

  it('give the shell its tray, and bring the window back from the Dock', () => {
    const source = readFileSync(path.resolve(__dirname, '../../src/main.ts'), 'utf8');
    expect(source).toContain('tray: nativeTray(icons, trayTemplateFile(');
    expect(source).toContain("app.on('activate', () => raise(shell?.window));");
  });

  it('read no environment variable to change what the app does', () => {
    for (const file of [
      'main.ts',
      'shell.ts',
      'app-protocol.ts',
      'dev/dev-config.ts',
      'packaged.ts',
    ]) {
      const source = readFileSync(path.resolve(__dirname, '../../src', file), 'utf8');
      expect(source, file).not.toContain('process.env');
    }
  });
});
