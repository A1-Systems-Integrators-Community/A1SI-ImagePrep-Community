// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// electron-builder's afterPack hook: on macOS, every Mach-O file of the engine (the bundled Node, the
// `.node` addons of sharp and onnxruntime-node, their dylibs) is signed with OUR identity and the entitlements of
// build/entitlements.mac.plist, which leave out `disable-library-validation` (Node's own signature carries it). With
// library validation on, a `.node` or dylib loads only if it is signed by the same team, so signing the nested files is
// not optional once the app has a real identity.
//
// The identity is read here, at build time, from IMAGEPREP_SIGN_IDENTITY (a Developer ID name or hash in the build
// machine's keychain). Without it the files are signed ad hoc (`-`), the unsigned CI build: no hardened runtime, because
// a hardened ad-hoc process cannot load ad-hoc libraries. The app itself is signed (or not) by electron-builder's own
// step after the fuses. Nothing here reads a secret; the identity is a name, not a key. Other platforms: nothing.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const MAGIC = new Set([
  0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca,
]);

/** Whether the file starts with a Mach-O or universal-binary magic number. */
function isMachO(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(4);
    return fs.readSync(fd, head, 0, 4, 0) === 4 && MAGIC.has(head.readUInt32BE(0));
  } finally {
    fs.closeSync(fd);
  }
}

function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (entry.isFile()) yield full;
    else throw new Error(`${full} is a link or special file: the engine folder holds none`);
  }
}

/** The `codesign` arguments for one file. Exported for the unit test. */
function signArgs(file, identity, entitlements) {
  const real = identity !== '-';
  const args = ['--force', '--sign', identity];
  if (real) args.push('--options', 'runtime', '--timestamp');
  // Only an executable takes entitlements (a dylib or addon inherits its host's).
  if (real && !/\.(node|dylib|so)$/.test(file)) args.push('--entitlements', entitlements);
  return [...args, file];
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const engine = path.join(app, 'Contents', 'Resources', 'engine');
  const identity = process.env.IMAGEPREP_SIGN_IDENTITY || '-';
  const entitlements = path.join(__dirname, 'entitlements.mac.plist');
  let count = 0;
  for (const file of files(engine)) {
    if (!isMachO(file)) continue;
    execFileSync('codesign', signArgs(file, identity, entitlements), { stdio: 'inherit' });
    count += 1;
  }
  if (count === 0) throw new Error(`no Mach-O file under ${engine}: the engine was not staged`);
  console.log(`  - signed ${count} engine binaries (${identity === '-' ? 'ad hoc' : 'identity'})`);
};

exports.isMachO = isMachO;
exports.MAGIC = [...MAGIC];
exports.signArgs = signArgs;
