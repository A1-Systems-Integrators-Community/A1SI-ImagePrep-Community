// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Stages the engine's resources for one OS and architecture: everything electron-builder copies to
// `<app>/Resources/engine` (macOS) or `<app>/resources/engine` (Windows, Linux). Nothing here is signed or published.
//
//   node tools/package-stage.mjs [--out <dir>] [--os darwin|linux|win32] [--cpu x64|arm64]
//
//   <out>/node/node[.exe]        the pinned Node (`make node`), with its license
//   <out>/dist/                  the esbuild bundle (`make engine-build`): sidecar.mjs, workers/,
//                                assets/ (YuNet model, DejaVu font, their licenses), models/ (the upscale model), and
//                                what a module adds (module-hooks.mjs)
//   <out>/node_modules/          sharp (libvips) and onnxruntime-node for the target only, as real files, installed at
//                                the versions of engine/package-lock.json and checked against its integrity values
//   <out>/notices/               the third-party notices (notices.mjs)
//
// The bundle finds its natives because `node_modules` sits beside `dist/` (Node's lookup walks up). No `.map` file, no
// development engine (`sidecar-dev.mjs`), no `.bin`, no other platform's binaries, and no install script ran
// (`--ignore-scripts`: onnxruntime-node's downloads CUDA libraries).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { moduleHooks } from './module-hooks.mjs';
import { writeNotices } from './notices.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(ROOT, '..');

/** The two native modules; everything else the bundle needs is inside the bundle. */
export const NATIVE_ROOTS = ['sharp', 'onnxruntime-node'];

/**
 * onnxruntime-node lists `adm-zip` and `global-agent` for its install script (which does not run here); at run time
 * it loads `onnxruntime-common` only.
 */
export const RUNTIME_DEPENDENCIES = { 'onnxruntime-node': ['onnxruntime-common'] };

/** sharp's WebAssembly fallback (and its emnapi and tslib): the real binaries are always present for the target. */
export const NOT_SHIPPED = ['@img/sharp-wasm32', '@emnapi/runtime'];

/** The lock's `node_modules/<name>` entry. */
const entryOf = (lock, name) => lock.packages[`node_modules/${name}`];

/** The versions the engine's lockfile resolved for the native roots (what the tests ran against). */
export function nativeVersions(engineLock) {
  const versions = {};
  for (const name of NATIVE_ROOTS) {
    const version = entryOf(engineLock, name)?.version;
    if (!version) throw new Error(`engine/package-lock.json has no ${name}`);
    versions[name] = version;
  }
  return versions;
}

/**
 * What the stage's own install resolved must be what the engine's lock holds: the same version and the same
 * `integrity` for every package it installed **and ships** (`only`: the runtime closure; what is pruned afterward, such as
 * onnxruntime-node's install-time dependencies, floats to newer versions and never reaches the package). Returns the
 * problems (empty when it is the same files).
 */
export function lockProblems(stageLock, engineLock, only = null) {
  const problems = [];
  for (const [key, entry] of Object.entries(stageLock.packages)) {
    if (key === '' || (only && !only.has(key))) continue;
    const known = engineLock.packages[key];
    if (!known) problems.push(`${key} is not in engine/package-lock.json`);
    else if (known.version !== entry.version)
      problems.push(`${key}: ${entry.version} installed, ${known.version} locked`);
    else if (!entry.integrity || known.integrity !== entry.integrity)
      problems.push(`${key}: integrity differs from engine/package-lock.json`);
  }
  return problems;
}

/** Package names (`node_modules/<name>` keys) to keep: the roots, their runtime dependencies and optional ones. */
export function runtimeClosure(stageLock) {
  const keep = new Set();
  const visit = (name) => {
    const key = `node_modules/${name}`;
    const entry = stageLock.packages[key];
    if (keep.has(key) || !entry || NOT_SHIPPED.includes(name)) return;
    keep.add(key);
    const wanted =
      RUNTIME_DEPENDENCIES[name] ??
      Object.keys({ ...entry.dependencies, ...entry.optionalDependencies });
    wanted.forEach(visit);
  };
  NATIVE_ROOTS.forEach(visit);
  return keep;
}

/**
 * Whether a path under `onnxruntime-node/bin/napi-v6/` belongs to another target. `parts` is the path below
 * `napi-v6`: `[os, arch, ...]`.
 */
export function otherTarget(parts, os, cpu) {
  return parts.length >= 1 && (parts[0] !== os || (parts.length >= 2 && parts[1] !== cpu));
}

function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function copyTree(from, to, skip = () => false) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    if (skip(source, entry)) continue;
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target, skip);
    else if (entry.isFile()) fs.copyFileSync(source, target);
    else
      throw new Error(`${source} is not a plain file or folder (a link would escape the package)`);
  }
}

/** The development engine in `dist/`: the shipped one with the test launcher and a port. */
export const isDevelopmentEngine = (name) => name.startsWith('sidecar-dev.');

/** Source maps name the build machine's paths and are no use to a user. */
function removeMaps(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) removeMaps(full);
    else if (entry.name.endsWith('.map')) fs.rmSync(full);
  }
}

function prune(nodeModules, stageLock, os, cpu) {
  const keep = runtimeClosure(stageLock);
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.name === '.bin' || entry.name.startsWith('.package-lock')) rmrf(full);
      else if (entry.isDirectory() && entry.name.startsWith('@')) {
        walk(full, `${prefix}${entry.name}/`);
        if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
      } else if (!keep.has(`node_modules/${prefix}${entry.name}`)) rmrf(full);
    }
  };
  walk(nodeModules, '');
  removeMaps(nodeModules);
  // Every OS's and architecture's binaries are in one onnxruntime-node package (about 290 MB).
  const napi = path.join(nodeModules, 'onnxruntime-node', 'bin', 'napi-v6');
  for (const first of fs.readdirSync(napi)) {
    const dir = path.join(napi, first);
    if (otherTarget([first], os, cpu)) rmrf(dir);
    else
      for (const second of fs.readdirSync(dir))
        if (otherTarget([first, second], os, cpu)) rmrf(path.join(dir, second));
  }
}

export async function stage({ out, os = process.platform, cpu = process.arch, log = console.log }) {
  const dist = path.join(ROOT, 'dist');
  const model = path.join(REPO, 'models', 'realesrgan-x4plus.onnx');
  const nodeDir = path.join(REPO, '.dev', 'node');
  const nodeFile =
    os === 'win32' ? path.join(nodeDir, 'node.exe') : path.join(nodeDir, 'bin', 'node');
  for (const [what, file, hint] of [
    ['the engine bundle', path.join(dist, 'sidecar.mjs'), 'make engine-build'],
    ['the upscale model', model, 'make engine-model'],
    ['the pinned Node', nodeFile, 'make node'],
  ])
    if (!fs.existsSync(file)) throw new Error(`${what} is missing (${file}): run ${hint}`);
  if (os !== process.platform)
    throw new Error('the pinned Node of this machine is for this OS: stage on the target OS');
  // What each module adds; a missing input stops the stage before anything is written
  const staged = [];
  for (const hook of await moduleHooks())
    if (hook.stage) staged.push(await hook.stage({ out, os, cpu, log }));

  rmrf(out);
  fs.mkdirSync(path.join(out, 'node'), { recursive: true });
  fs.copyFileSync(nodeFile, path.join(out, 'node', path.basename(nodeFile)));
  fs.chmodSync(path.join(out, 'node', path.basename(nodeFile)), 0o755);
  if (fs.existsSync(path.join(nodeDir, 'LICENSE')))
    fs.copyFileSync(path.join(nodeDir, 'LICENSE'), path.join(out, 'node', 'LICENSE'));

  copyTree(
    dist,
    path.join(out, 'dist'),
    (source) =>
      source.endsWith('.map') ||
      isDevelopmentEngine(path.basename(source)) ||
      staged.some((s) => s.skip?.(source, dist)),
  );
  for (const s of staged) s.install?.();
  fs.mkdirSync(path.join(out, 'dist', 'models'), { recursive: true });
  fs.copyFileSync(model, path.join(out, 'dist', 'models', path.basename(model)));

  const engineLock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const versions = nativeVersions(engineLock);
  fs.writeFileSync(
    path.join(out, 'package.json'),
    JSON.stringify({ name: 'imageprep-natives', private: true, dependencies: versions }, null, 2),
  );
  log(
    `staging ${Object.entries(versions)
      .map(([n, v]) => `${n}@${v}`)
      .join(', ')} for ${os}-${cpu}`,
  );
  execFileSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    [
      'install',
      '--omit=dev',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      `--os=${os}`,
      `--cpu=${cpu}`,
    ],
    {
      cwd: out,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      // The npm beside this Node, not the computer's
      env: {
        ...process.env,
        PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`,
      },
    },
  );
  const stageLock = JSON.parse(fs.readFileSync(path.join(out, 'package-lock.json'), 'utf8'));
  const problems = lockProblems(stageLock, engineLock, runtimeClosure(stageLock));
  if (problems.length)
    throw new Error(`the install is not the locked one:\n${problems.join('\n')}`);
  prune(path.join(out, 'node_modules'), stageLock, os, cpu);
  rmrf(path.join(out, 'package.json'));
  rmrf(path.join(out, 'package-lock.json'));
  await writeNotices({ out, os, context: Object.assign({}, ...staged.map((s) => s.context)), log });
  log(`staged ${out}`);
}

function flag(args, name) {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const out = path.resolve(flag(args, 'out') ?? path.join(REPO, 'desktop', 'engine-stage'));
  await stage({ out, os: flag(args, 'os'), cpu: flag(args, 'cpu') });
}
