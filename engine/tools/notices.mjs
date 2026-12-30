// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The third-party notices a package carries: every bundled library with its license text, in
// `notices/THIRD-PARTY-NOTICES.txt`, and Electron's and Chromium's own files beside it in `notices/electron/`.
// package-stage.mjs calls `writeNotices`; `node tools/notices.mjs --update` fetches the texts of the components that
// ship none of their own (engine/notices/components.json) into engine/notices/texts/.
//
// Where the texts come from: npm packages (the engine's bundled and native ones, the UI's) from their own folder in
// node_modules, or texts/npm/<name>.txt when a package ships none; the libraries inside sharp's libvips from
// versions.json and texts/; Node from the pinned archive; Electron from its download; a module's from its own folder
// (module-hooks.mjs). Anything without a text, or with a text of another version, stops the stage.
//
// A project whose code the engine follows is a component of `extra` too. Its `files` are the engine's files that follow it
// (each names its holders in its own header; test/notices.test.ts holds the two together), and its `headers` are source
// files of the project whose first comment is a notice of its own: that comment is the text.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { identity } from '../../desktop/tools/modules.mjs';
import { moduleHooks } from './module-hooks.mjs';
import { workspacePackages } from './modules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const REPO = path.resolve(ROOT, '..');
const NOTICES = path.join(ROOT, 'notices');
const TEXTS = path.join(NOTICES, 'texts');

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
/** The folders with components.json and texts/: the engine's, then each module's. */
export const noticeDirs = (hooks) => [NOTICES, ...hooks.flatMap((h) => h.notices?.dir ?? [])];

/** components.json of every folder as one. */
export function readComponents(dirs = [NOTICES]) {
  const all = dirs.map((dir) => readJson(path.join(dir, 'components.json')));
  return {
    libvips: Object.assign({}, ...all.map((c) => c.libvips)),
    extra: Object.assign({}, ...all.map((c) => c.extra)),
  };
}

/** The texts folder that holds `key`, with its index entry. */
function holderOf(key, dirs) {
  for (const dir of dirs) {
    const texts = path.join(dir, 'texts');
    const known = readJson(path.join(texts, 'index.json'))[key];
    if (known) return { texts, known };
  }
  return {};
}

/**
 * The version a component of components.json has now: its own, the one of the pin it names (`versionFrom`
 * `engine:<package>`), or what a module's `versionOf` says of the name before the colon.
 */
export function versionOf(entry, hooks = [], context = {}) {
  if (!entry.versionFrom) return entry.version;
  const [where, name] = entry.versionFrom.split(':');
  if (where === 'engine') {
    const lock = readJson(path.join(ROOT, 'package-lock.json'));
    return lock.packages[`node_modules/${name}`].version;
  }
  const version = hooks.map((h) => h.notices?.versionOf?.[where]?.(name, context)).find(Boolean);
  if (!version) throw new Error(`no version for ${entry.versionFrom}`);
  return version;
}

/** The keys of the components whose code or data is inside the engine's own files (`files`). */
export const followedProjects = ({ extra } = readComponents()) =>
  Object.keys(extra).filter((key) => extra[key].files?.length);

/** The comments a source file opens with (C, C++ or `#`), as they are. */
export function leadingComment(source) {
  const found =
    /^(?:\s*(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*|#(?!include|define|if|pragma|!)[^\n]*))+/.exec(source);
  return found ? `${found[0].trim()}\n` : '';
}

/** The committed texts of one component, or an error that says how to get them. */
export function textsOf(key, version, dirs = [NOTICES]) {
  const { texts, known } = holderOf(key, dirs);
  if (!known || known.version !== version)
    throw new Error(
      `no license text for ${key} ${version} (${known ? `the texts are of ${known.version}` : 'none'}): ` +
        'run `node tools/notices.mjs --update`',
    );
  const { extra, libvips } = readComponents(dirs);
  const entry = extra[key] ?? libvips[key];
  const wanted = (entry?.urls?.length ?? 0) + (entry?.headers?.length ?? 0);
  if (known.files.length < wanted)
    throw new Error(
      `${key} ${version} has ${known.files.length} of its ${wanted} texts: run with --update`,
    );
  return known.files.map((file) => fs.readFileSync(path.join(texts, file), 'utf8'));
}

const LICENSE_FILE = /^(licen[sc]e|copying|notice|copyright)([-._].*)?$/i;

/** `{name, version, license, texts}` of the package in `dir`; `override` is its committed text when it ships none. */
export function npmPackage(dir, override = path.join(TEXTS, 'npm')) {
  const { name, version, license } = readJson(path.join(dir, 'package.json'));
  let texts = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => fs.readFileSync(path.join(dir, entry.name), 'utf8'))
    .sort();
  if (!texts.length) {
    const file = path.join(override, `${name.replace('/', '__')}.txt`);
    if (!fs.existsSync(file))
      throw new Error(`${name}@${version} ships no license file: add ${file}`);
    texts = [fs.readFileSync(file, 'utf8')];
  }
  return { name, version, license: license ?? 'see the text', texts };
}

/** The installed production packages of the npm project at `dir` (what its lockfile does not mark `dev`). */
export function productionPackages(dir) {
  const { packages } = readJson(path.join(dir, 'package-lock.json'));
  return Object.entries(packages)
    .filter(([key, entry]) => key.startsWith('node_modules/') && !entry.dev && !entry.link)
    .map(([key]) => path.join(dir, key))
    .filter((folder) => fs.existsSync(path.join(folder, 'package.json')));
}

/** Every package folder under a staged `node_modules` (scoped ones included). */
export function stagedPackages(nodeModules) {
  return fs.readdirSync(nodeModules).flatMap((name) => {
    const dir = path.join(nodeModules, name);
    if (name.startsWith('@')) return fs.readdirSync(dir).map((inner) => path.join(dir, inner));
    return fs.existsSync(path.join(dir, 'package.json')) ? [dir] : [];
  });
}

/** The package folders esbuild would bundle into the sidecar and its workers: a dev dependency that is imported shows. */
export async function bundledPackages() {
  const { build } = await import('esbuild');
  const entries = [path.join(ROOT, 'packages/sidecar/src/main.ts')];
  for (const { dir: packageDir } of workspacePackages(ROOT)) {
    const dir = path.join(packageDir, 'src', 'worker');
    if (fs.existsSync(dir))
      entries.push(
        ...fs
          .readdirSync(dir)
          .filter((name) => name.endsWith('.ts'))
          .map((name) => path.join(dir, name)),
      );
  }
  const result = await build({
    entryPoints: entries,
    absWorkingDir: ROOT,
    outdir: path.join(ROOT, 'dist'),
    bundle: true,
    write: false,
    metafile: true,
    platform: 'node',
    format: 'esm',
    external: ['sharp', 'onnxruntime-node', 'better-sqlite3'],
    logLevel: 'silent',
  });
  const folders = new Set();
  for (const input of Object.keys(result.metafile.inputs)) {
    const found = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
    if (found) folders.add(path.join(ROOT, found[1]));
  }
  return [...folders];
}

/** The text: a contents list, then each component's license texts. */
export function render(sections, preamble) {
  const rule = '='.repeat(100);
  const title = (s) => `${s.name}${s.version ? ` ${s.version}` : ''} - ${s.license}`;
  return [
    preamble,
    rule,
    'CONTENTS',
    ...sections.map((s, i) => `${i + 1}. ${title(s)}`),
    ...sections.flatMap((s, i) => [
      rule,
      `${i + 1}. ${title(s)}`,
      ...(s.note ? [s.note] : []),
      rule,
      s.texts.map((text) => text.replaceAll('\r\n', '\n').trim()).join(`\n\n${'-'.repeat(60)}\n\n`),
    ]),
    '',
  ].join('\n');
}

const preambleOf = (modules) => `${identity().name}: third-party software

This application includes the software listed below, each under its own license.
This software is based in part on the work of the Independent JPEG Group.

sharp's libvips and the libraries inside it (node_modules/@img) are shared libraries, unmodified. Their source code is at
https://github.com/lovell/sharp-libvips, at the versions listed below.
${modules.map((text) => `\n${text}`).join('')}`;

/**
 * Writes `<out>/notices/` for the package staged in `out` (node_modules, node/LICENSE and what the modules install are
 * already there); `context` is what the modules' stages returned, `os` the target's.
 */
export async function writeNotices({ out, os, context = {}, log = console.log }) {
  const hooks = await moduleHooks();
  const dirs = noticeDirs(hooks);
  const components = readComponents(dirs);
  const extra = (key) => {
    const entry = components.extra[key];
    const version = versionOf(entry, hooks, context);
    const texts = textsOf(key, entry.textVersion ?? version, dirs);
    const note = entry.files && `Followed in: ${entry.files.join(', ')}`;
    return { name: entry.title, version, license: entry.license, note, texts };
  };
  const sections = [];
  for (const hook of hooks)
    sections.push(...(hook.notices?.sections?.({ os, context, extra }) ?? []));

  const nodeVersion = fs.readFileSync(path.join(ROOT, '.node-version'), 'utf8').trim();
  sections.push({
    name: 'Node.js (node/) and the libraries it contains',
    version: nodeVersion,
    license: 'MIT and others, below',
    texts: [fs.readFileSync(path.join(out, 'node', 'LICENSE'), 'utf8')],
  });

  const electron = path.join(REPO, 'desktop', 'node_modules', 'electron');
  const electronFiles = ['LICENSE', 'LICENSES.chromium.html'];
  // Electron 45 downloads its binary on first use; install.js checks it against the package's own checksums
  if (!electronFiles.every((file) => fs.existsSync(path.join(electron, 'dist', file))))
    execFileSync(process.execPath, [path.join(electron, 'install.js')], { stdio: 'inherit' });
  fs.mkdirSync(path.join(out, 'notices', 'electron'), { recursive: true });
  for (const file of electronFiles)
    fs.copyFileSync(path.join(electron, 'dist', file), path.join(out, 'notices', 'electron', file));
  sections.push({
    name: 'Electron',
    version: readJson(path.join(electron, 'package.json')).version,
    license: 'MIT; Chromium and its parts in notices/electron/LICENSES.chromium.html',
    texts: [fs.readFileSync(path.join(electron, 'dist', 'LICENSE'), 'utf8')],
  });

  // the natives: what is really in the package
  const vips = new Map();
  for (const dir of stagedPackages(path.join(out, 'node_modules'))) {
    const versions = path.join(dir, 'versions.json');
    if (fs.existsSync(versions))
      for (const [name, version] of Object.entries(readJson(versions))) vips.set(name, version);
    const { name } = readJson(path.join(dir, 'package.json'));
    if (name.startsWith('onnxruntime-') || name.startsWith('@img/sharp-libvips-')) continue;
    sections.push(npmPackage(dir));
  }
  if (!vips.size) throw new Error('no versions.json among the staged natives: libvips is unlisted');
  sections.push(extra('onnxruntime'));
  for (const [name, version] of [...vips].sort()) {
    const entry = components.libvips[name];
    if (!entry) throw new Error(`components.json names no license for libvips' ${name}`);
    sections.push({
      name: `${entry.title} (in libvips)`,
      version,
      license: entry.license,
      texts: textsOf(name, version, dirs),
    });
  }
  sections.push(extra('gnu'));

  // the bundles: the engine's and the UI's npm packages
  const seen = new Set(sections.map((s) => `${s.name}@${s.version}`));
  const folders = [
    ...productionPackages(ROOT),
    ...(await bundledPackages()),
    ...productionPackages(path.join(REPO, 'frontend')),
    ...productionPackages(path.join(REPO, 'desktop')),
  ];
  const bundled = [];
  for (const dir of folders) {
    const { name, version } = readJson(path.join(dir, 'package.json'));
    // the natives are listed from the stage, the other platforms' are not in this package
    if (/^(@img\/sharp|@emnapi\/|onnxruntime-)/.test(name) || name === 'sharp') continue;
    if (seen.has(`${name}@${version}`)) continue;
    seen.add(`${name}@${version}`);
    bundled.push(npmPackage(dir));
  }
  sections.push(...bundled.sort((a, b) => a.name.localeCompare(b.name)));

  const owed = hooks.flatMap((h) => h.notices?.extra ?? []);
  for (const key of [...owed, ...followedProjects()]) sections.push(extra(key));
  const asset = (file, name, license) => ({
    name,
    license,
    texts: [fs.readFileSync(path.join(out, 'dist', 'assets', file), 'utf8')],
  });
  sections.push(
    asset('YUNET-LICENSE.txt', 'YuNet face detection model (dist/assets)', 'MIT'),
    asset('DejaVuSans-LICENSE.txt', 'DejaVu Sans font (dist/assets)', 'Bitstream Vera and Arev'),
  );

  const file = path.join(out, 'notices', 'THIRD-PARTY-NOTICES.txt');
  const modules = hooks.flatMap((h) => h.notices?.preamble?.(context) ?? []);
  fs.writeFileSync(file, render(sections, preambleOf(modules)));
  log(`notices: ${sections.length} components in ${file}`);
  return sections;
}

const template = (url, version) =>
  url
    .replaceAll('{v}', version)
    .replaceAll('{v_}', version.replaceAll('.', '_'))
    .replaceAll('{v-}', version.replaceAll('.', '-'));

async function fetchText(url, base64) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${response.status}: ${url}`);
  const body = await response.text();
  const text = base64 ? Buffer.from(body, 'base64').toString('utf8') : body;
  if (!text.trim() || /^\s*<(!doctype|html)/i.test(text)) throw new Error(`not a text: ${url}`);
  return text;
}

/** Fetches every text components.json names, at the versions in use now, into texts/. */
export async function update(log = console.log) {
  const hooks = await moduleHooks();
  for (const dir of noticeDirs(hooks)) await updateFolder(dir, hooks, log);
}

async function updateFolder(folder, hooks, log) {
  const components = readComponents([folder]);
  const TEXTS = path.join(folder, 'texts');
  const vipsDir = path.join(ROOT, 'node_modules', '@img');
  const libvips = fs.readdirSync(vipsDir).find((name) => name.startsWith('sharp-libvips-'));
  const versions = readJson(path.join(vipsDir, libvips, 'versions.json'));
  const wanted = [
    ...(components.libvips && folder === NOTICES ? Object.entries(versions) : []).map(
      ([key, version]) => {
        const entry = components.libvips[key];
        if (!entry) throw new Error(`components.json names no license for libvips' ${key}`);
        return [key, entry, version];
      },
    ),
    ...Object.entries(components.extra).map(([key, entry]) => [
      key,
      entry,
      entry.textVersion ?? versionOf(entry, hooks),
    ]),
  ];
  const index = {};
  const failed = [];
  for (const [key, entry, version] of wanted) {
    const files = [];
    // a file of an earlier version or address must not stay beside the new ones
    fs.rmSync(path.join(TEXTS, key), { recursive: true, force: true });
    const sources = [
      ...entry.urls.map((url) => ({ url, header: false })),
      ...(entry.headers ?? []).map((url) => ({ url, header: true })),
    ];
    for (const [i, { url, header }] of sources.entries()) {
      const address = template(url, version);
      try {
        const whole = await fetchText(address, entry.base64);
        const text = header ? leadingComment(whole.replaceAll('\r\n', '\n')) : whole;
        if (!text) throw new Error(`no comment at the top: ${address}`);
        const name = path.posix.basename(new URL(address).pathname);
        const file = `${key}/${i + 1}-${name}${header && !name.endsWith('.txt') ? '.txt' : ''}`;
        fs.mkdirSync(path.join(TEXTS, key), { recursive: true });
        fs.writeFileSync(path.join(TEXTS, file), text.replaceAll('\r\n', '\n'));
        files.push(file);
      } catch (error) {
        failed.push(error instanceof Error ? error.message : String(error));
      }
    }
    index[key] = { version, files };
    log(`${key} ${version}: ${files.length} of ${sources.length}`);
  }
  if (failed.length) throw new Error(`not fetched:\n${failed.join('\n')}`);
  fs.writeFileSync(path.join(TEXTS, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv.includes('--update')) {
    console.error('usage: node tools/notices.mjs --update');
    process.exit(64);
  }
  update().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
