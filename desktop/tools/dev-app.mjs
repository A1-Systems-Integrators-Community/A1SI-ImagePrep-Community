// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Prints the executable `make desktop-dev` starts on macOS: the one in a branded copy of Electron.app at
// desktop/.dev-app/ (gitignored). macOS takes the menu-bar title, the Dock name and the app switcher's name from the
// bundle's Info.plist, which nothing can change from inside the app.
//
// THE COPY IS NEVER RE-SIGNED. A dev profile's secrets are encrypted with a key in the login keychain, and that item
// trusts Electron by its code hash. Electron's binary is linker-signed with its Info.plist not bound and no sealed
// resources, so a new name and icon leave the hash as it is; `codesign --sign` would change it, and the existing profile
// would ask for the keychain password or refuse to start. So the script checks both (before copying, and the copy's hash
// after), and if either does not hold it prints the unbranded Electron and says why.
//
// The executable keeps its name, `Electron`: by any other name Electron calls itself packaged and dev mode is refused.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { identity } from './modules.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = path.join(desktop, 'node_modules', 'electron');
const source = path.join(electron, 'dist', 'Electron.app');
const icon = path.join(desktop, 'build.generated', 'icons', 'icon.icns');
const { name, appId } = identity();
const home = path.join(desktop, '.dev-app');
const bundle = path.join(home, `${name}.app`);
const stampFile = path.join(home, 'stamp');
const executable = (app) => path.join(app, 'Contents', 'MacOS', 'Electron');

const PLIST = {
  CFBundleName: name,
  CFBundleDisplayName: name,
  CFBundleIdentifier: `${appId}.dev`,
};

function signature(app) {
  const run = spawnSync('codesign', ['-dvvv', app], { encoding: 'utf8' });
  const text = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  return {
    cdhash: /^CDHash=([0-9a-f]+)$/m.exec(text)?.[1] ?? null,
    unbound: /^Info\.plist=not bound$/m.test(text) && /^Sealed Resources=none$/m.test(text),
  };
}

const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function branded() {
  const original = signature(source);
  if (!original.cdhash || !original.unbound) {
    throw new Error(
      "this Electron's signature covers its Info.plist or resources, so a renamed copy would need re-signing",
    );
  }
  const { version } = JSON.parse(fs.readFileSync(path.join(electron, 'package.json'), 'utf8'));
  const stamp = JSON.stringify({ version, cdhash: original.cdhash, icon: sha256(icon), PLIST });
  if (
    fs.existsSync(stampFile) &&
    fs.readFileSync(stampFile, 'utf8') === stamp &&
    fs.existsSync(executable(bundle)) &&
    signature(bundle).cdhash === original.cdhash
  ) {
    return executable(bundle);
  }
  fs.rmSync(home, { recursive: true, force: true });
  const staging = path.join(home, 'staging.app');
  fs.mkdirSync(home);
  execFileSync('ditto', [source, staging]);
  const plist = path.join(staging, 'Contents', 'Info.plist');
  for (const [key, value] of Object.entries(PLIST)) {
    execFileSync('plutil', ['-replace', key, '-string', value, plist]);
  }
  fs.copyFileSync(icon, path.join(staging, 'Contents', 'Resources', 'electron.icns'));
  fs.renameSync(staging, bundle);
  if (signature(bundle).cdhash !== original.cdhash) {
    throw new Error("the renamed copy does not have Electron's code hash");
  }
  fs.writeFileSync(stampFile, stamp);
  return executable(bundle);
}

let chosen = executable(source);
if (process.platform === 'darwin') {
  try {
    chosen = branded();
  } catch (error) {
    fs.rmSync(home, { recursive: true, force: true });
    console.error(`dev-app: starting the unbranded Electron: ${error.message}`);
  }
}
process.stdout.write(`${chosen}\n`);
