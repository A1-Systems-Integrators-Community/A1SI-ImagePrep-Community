// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Audits and smoke-tests what electron-builder made, for this OS: `make desktop-package-check`, and each
// OS's job in `ci-package.yml`.
//
//   node tools/package-check.mjs <desktop/release> [--install] [--leak <path>]...
//
// Without `--install` it checks the unpacked app folder electron-builder leaves beside the installers. With
// `--install` it checks the INSTALLABLE ARTIFACTS instead, the way a person gets them:
//   macOS    the DMG is attached read-only, the .app copied out with `ditto`, the DMG detached;
//   Linux    the .deb is unpacked with `dpkg-deb -x` (it is launched by the workflow after `dpkg -i`);
//   Windows  the NSIS installer runs silently (per user), the installed folder is checked, then it is uninstalled
//            and the folder must be gone.
// Each tree gets package-audit.mjs, then package-smoke.mjs on its engine folder, and with `--launch` (macOS and
// Windows) package-launch.mjs on the app executable of THAT tree: with `--install` the installed copy. Exit 1 on any
// failure.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { audit, findEngine, windowsTypeProblems, windowsTypes } from './package-audit.mjs';
import { indexTitle, launch, report } from './package-launch.mjs';
import { main as smoke } from './package-smoke.mjs';

const find = (dir, pattern) =>
  fs
    .readdirSync(dir)
    .filter((name) => pattern.test(name))
    .map((name) => path.join(dir, name));

function one(list, what) {
  if (list.length !== 1) throw new Error(`expected one ${what}, found ${list.length}`);
  return list[0];
}

/** The app's own executable: `Contents/MacOS/<name>` in a .app, else the .exe or the executable beside `resources/`. */
export function executableOf(app) {
  if (app.endsWith('.app')) {
    const dir = path.join(app, 'Contents', 'MacOS');
    return path.join(dir, one(fs.readdirSync(dir), 'executable in Contents/MacOS'));
  }
  return one(
    find(app, /^(?!Uninstall).*\.exe$/).filter((file) => !/crashpad|elevate/i.test(file)),
    'application .exe',
  );
}

/** The trees to check: `{name, app, deb?, done()}`. */
export function locate(release, install, work) {
  const platform = process.platform;
  if (!install) {
    const unpacked = find(release, /^(mac(-arm64|-x64)?|linux-unpacked|win-unpacked)$/);
    const dir = one(unpacked, 'unpacked app folder');
    const app = platform === 'darwin' ? one(find(dir, /\.app$/), '.app') : dir;
    return [{ name: 'unpacked app', app, executable: executableOf(app), done() {} }];
  }
  if (platform === 'darwin') {
    const dmg = one(find(release, /\.dmg$/), '.dmg');
    const mount = path.join(work, 'mount');
    fs.mkdirSync(mount);
    execFileSync(
      'hdiutil',
      ['attach', '-nobrowse', '-readonly', '-noverify', '-mountpoint', mount, dmg],
      // The DMG shows the license as an agreement, which hdiutil asks about on stdin (without a pager).
      {
        input: 'Y\n',
        stdio: ['pipe', 'inherit', 'inherit'],
        env: { ...process.env, PAGER: 'cat' },
      },
    );
    const installed = path.join(work, 'installed');
    fs.mkdirSync(installed);
    try {
      const source = one(find(mount, /\.app$/), '.app in the DMG');
      execFileSync('ditto', [source, path.join(installed, path.basename(source))]);
    } finally {
      execFileSync('hdiutil', ['detach', mount, '-force'], { stdio: 'inherit' });
    }
    const copy = one(find(installed, /\.app$/), '.app');
    return [{ name: 'DMG', app: copy, executable: executableOf(copy), done() {} }];
  }
  if (platform === 'linux') {
    const deb = one(find(release, /\.deb$/), '.deb');
    const debRoot = path.join(work, 'deb');
    execFileSync('dpkg-deb', ['-x', deb, debRoot]);
    // Linux ships the .deb only. It is not launched from here: the workflow installs it with
    // dpkg (so chrome-sandbox gets its mode and the AppArmor profile its place) and launches that installed copy.
    return [{ name: '.deb', app: path.join(debRoot, 'opt'), deb, done() {} }];
  }
  // Windows
  const setup = one(find(release, /Setup.*\.exe$/), 'installer');
  const programs = path.join(process.env.LOCALAPPDATA ?? '', 'Programs');
  const before = new Set(fs.existsSync(programs) ? fs.readdirSync(programs) : []);
  const run = spawnSync(setup, ['/S'], { stdio: 'inherit', timeout: 300_000 });
  if (run.status !== 0) throw new Error(`the installer exited ${run.status}`);
  // /S returns when the installer process ends; the app folder is complete by then, but allow the file system a moment
  const deadline = Date.now() + 60_000;
  let installed = null;
  while (!installed && Date.now() < deadline) {
    installed = fs.readdirSync(programs).find((name) => !before.has(name));
    if (!installed) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
  if (!installed) throw new Error('nothing was installed under Programs');
  const dir = path.join(programs, installed);
  return [
    {
      name: 'NSIS installer',
      app: dir,
      executable: executableOf(dir),
      done() {
        const uninstaller = one(find(dir, /^Uninstall.*\.exe$/), 'uninstaller');
        spawnSync(uninstaller, ['/S'], { stdio: 'inherit', timeout: 300_000 });
        // the uninstaller copies itself away and returns early: wait for the folder to go
        const end = Date.now() + 60_000;
        // Its own class, with what opens it. The uninstaller leaves the ending's default value, which then names a class
        // that isn't there: Windows passes over it.
        const typed = () => windowsTypes().command !== null;
        while ((fs.existsSync(path.join(dir, 'resources')) || typed()) && Date.now() < end)
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
        if (fs.existsSync(path.join(dir, 'resources')))
          throw new Error('uninstalling left the app behind');
        if (typed()) throw new Error('uninstalling left the file type behind');
        console.log('PASS  the installer uninstalls cleanly');
      },
    },
  ];
}

export async function check(release, { install, leaks, launchApp = false }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-check-'));
  let failed = 0;
  let trees = [];
  try {
    trees = locate(release, install, work);
    for (const tree of trees) {
      console.log(`\n=== ${tree.name}: ${tree.app}`);
      failed += audit({ app: tree.app, leaks, deb: tree.deb }).length;
      if (process.platform === 'win32') {
        const problems = windowsTypeProblems(windowsTypes(), tree.executable);
        console.log(
          `${problems.length ? 'FAIL' : 'PASS'}  Windows: the app has its own name and opens an exported library and nothing else`,
        );
        for (const problem of problems) console.log(`        ${problem}`);
        failed += problems.length ? 1 : 0;
      }
      failed += await smoke([findEngine(tree.app)]);
      if (launchApp && tree.executable) {
        // the installed copy itself, the way a person starts it
        const ui = path.join(path.dirname(findEngine(tree.app)), 'ui', 'index.html');
        console.log(`--- launching ${tree.executable}`);
        failed += report(await launch(tree.executable, { uiTitle: indexTitle(ui) }));
      }
    }
  } finally {
    for (const tree of trees) {
      try {
        tree.done();
      } catch (error) {
        console.log(`FAIL  ${error.message}`);
        failed += 1;
      }
    }
    fs.rmSync(work, { recursive: true, force: true });
  }
  return failed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const leaks = args.flatMap((a, i) => (a === '--leak' ? [args[i + 1]] : []));
  const failed = await check(path.resolve(args[0] ?? ''), {
    install: args.includes('--install'),
    launchApp: args.includes('--launch'),
    leaks,
  });
  console.log(failed ? `\n${failed} check group(s) failed` : '\npackage check passed');
  process.exit(failed ? 1 : 0);
}
