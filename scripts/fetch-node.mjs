// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Fetches the project's Node (.node-version, engine/node.lock.json) for this OS and architecture from nodejs.org,
// verifies the archive's SHA-256 against the committed lock AND the official SHASUMS256.txt for that version (a
// mismatch of either refuses), and unpacks it to .dev/node/ (gitignored). Prints the node binary's path.
//
//   node scripts/fetch-node.mjs                  fetch (a no-op when .dev/node already holds the pinned version)
//   node scripts/fetch-node.mjs --update 24.25.0 re-pin: rewrite .node-version, the lock (from the official SHASUMS)
//                                                and the version each package.json accepts
//   node scripts/fetch-node.mjs --dest <dir>     unpack elsewhere (tests)
//
// The release signature (SHASUMS256.txt.sig) is not checked: the lock is reviewed in a PR and the digest comes from
// nodejs.org over TLS. This file is the one thing another Node may run, since it is what brings the right one: it needs
// no package, only the system `tar` (bsdtar on Windows reads the .zip).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCK = path.join(repo, 'engine', 'node.lock.json');
const PIN = path.join(repo, '.node-version');
/** Each refuses `npm ci`, `npm run` and `npx` on any other Node (`devEngines`). */
const MANIFESTS = ['desktop', 'e2e', 'engine', 'frontend'].map((dir) =>
  path.join(repo, dir, 'package.json'),
);
const BASE = 'https://nodejs.org/dist';
export const PLATFORMS = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64',
  'linux-x64',
  'win-arm64',
  'win-x64',
];

/** The nodejs.org platform key for process.platform and process.arch. */
export function platformKey(platform = process.platform, arch = process.arch) {
  const os = { darwin: 'darwin', linux: 'linux', win32: 'win' }[platform];
  if (!os || !['arm64', 'x64'].includes(arch))
    throw new Error(`no pinned Node for ${platform}/${arch}`);
  return `${os}-${arch}`;
}

export const archiveName = (version, key) =>
  `node-v${version}-${key}.${key.startsWith('win') ? 'zip' : 'tar.gz'}`;

/** Parses SHASUMS256.txt into { fileName: sha256 }. */
export function parseShasums(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line.trim());
    if (m) out[m[2]] = m[1];
  }
  return out;
}

export function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Throws unless the file's SHA-256 equals `expected`. */
export function verifyFile(file, expected, what) {
  const actual = sha256File(file);
  if (actual !== expected) {
    throw new Error(`${what}: SHA-256 mismatch (expected ${expected}, got ${actual}); refusing`);
  }
}

const binaryIn = (dest, key) =>
  path.join(dest, key.startsWith('win') ? 'node.exe' : path.join('bin', 'node'));

async function get(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}

/** A package.json's text with `version` as the Node its `devEngines` accepts, and nothing else changed. */
export function withNodeVersion(text, version) {
  const runtime = /("devEngines": \{\s*"runtime": \{\s*"name": "node",\s*"version": ")[^"]+(")/;
  if (!runtime.test(text)) throw new Error('a package.json names no Node in devEngines.runtime');
  return text.replace(runtime, `$1${version}$2`);
}

async function update(version) {
  if (!/^24\.\d+\.\d+$/.test(version))
    throw new Error(`"${version}": the pin is a Node 24 LTS release, e.g. 24.24.0`);
  const sums = parseShasums(await (await get(`${BASE}/v${version}/SHASUMS256.txt`)).text());
  const files = {};
  for (const key of PLATFORMS) {
    const file = archiveName(version, key);
    if (!sums[file]) throw new Error(`SHASUMS256.txt has no ${file}`);
    files[key] = { file, sha256: sums[file] };
  }
  fs.writeFileSync(LOCK, `${JSON.stringify({ version, files }, null, 2)}\n`);
  fs.writeFileSync(PIN, `${version}\n`);
  for (const file of MANIFESTS)
    fs.writeFileSync(file, withNodeVersion(fs.readFileSync(file, 'utf8'), version));
  console.log(`fetch-node: pinned ${version}; review the diff of engine/node.lock.json`);
}

// Windows: System32's bsdtar reads .zip; a `tar` earlier on PATH (Git's GNU tar) does not.
const tarCommand = () =>
  process.platform === 'win32'
    ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';

/**
 * Installs the pinned Node under `dest` and returns its binary. `lockFile`, `pinFile` and `fetchImpl` exist for the
 * tests. The marker files hold the pinned version and the SHA-256 of the binary as installed; a cached install is
 * used only while both still match, so a changed or replaced binary is fetched and verified again.
 */
export async function fetchNode({
  dest = path.join(repo, '.dev', 'node'),
  key = platformKey(),
  lockFile = LOCK,
  pinFile = PIN,
  fetchImpl = fetch,
} = {}) {
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  const pin = fs.readFileSync(pinFile, 'utf8').trim();
  if (pin !== lock.version)
    throw new Error(`.node-version (${pin}) and the lock (${lock.version}) disagree`);
  const entry = lock.files[key];
  if (!entry) throw new Error(`the lock has no ${key}`);
  const marker = path.join(dest, '.node-version');
  const hashMarker = path.join(dest, '.node-sha256');
  const bin = binaryIn(dest, key);
  if (
    fs.existsSync(marker) &&
    fs.readFileSync(marker, 'utf8').trim() === lock.version &&
    fs.existsSync(bin) &&
    fs.existsSync(hashMarker) &&
    fs.readFileSync(hashMarker, 'utf8').trim() === sha256File(bin)
  ) {
    return bin;
  }

  const official = parseShasums(
    await (await get(`${BASE}/v${lock.version}/SHASUMS256.txt`, fetchImpl)).text(),
  );
  if (official[entry.file] !== entry.sha256) {
    throw new Error(
      `the lock's hash for ${entry.file} differs from nodejs.org's SHASUMS256.txt; refusing`,
    );
  }

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const work = fs.mkdtempSync(`${dest}.work-`);
  try {
    const archive = path.join(work, entry.file);
    const res = await get(`${BASE}/v${lock.version}/${entry.file}`, fetchImpl);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(archive));
    verifyFile(archive, entry.sha256, entry.file);
    const unpacked = path.join(work, 'unpacked');
    fs.mkdirSync(unpacked);
    execFileSync(tarCommand(), ['-xf', archive, '-C', unpacked, '--strip-components=1'], {
      stdio: 'inherit',
    });
    const unpackedBin = binaryIn(unpacked, key);
    if (!fs.existsSync(unpackedBin))
      throw new Error(`${entry.file} holds no ${path.basename(bin)}`);
    fs.writeFileSync(path.join(unpacked, '.node-version'), `${lock.version}\n`);
    fs.writeFileSync(path.join(unpacked, '.node-sha256'), `${sha256File(unpackedBin)}\n`);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(unpacked, dest);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  return bin;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === '--update') {
      await update(args[1] ?? '');
    } else {
      const i = args.indexOf('--dest');
      const bin = await fetchNode(i >= 0 ? { dest: path.resolve(args[i + 1]) } : {});
      const lock = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
      const got = execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim();
      if (got !== `v${lock.version}`)
        throw new Error(`${bin} reports ${got}, expected v${lock.version}`);
      console.log(bin);
    }
  } catch (e) {
    console.error(`fetch-node: ${e.message}`);
    process.exit(1);
  }
}
