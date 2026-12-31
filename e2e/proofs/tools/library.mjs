#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The proof library: public images pinned by SHA-256, and the variants made from them. The library folder is not in git (see
 * e2e/proofs/README.md); this tool builds and checks it.
 *
 *   node e2e/proofs/tools/library.mjs status                    what is in the library and what is missing
 *   node e2e/proofs/tools/library.mjs fetch [--only <prefix>] [--origin <type>]
 *                                                               download what is missing and pin new hashes
 *   node e2e/proofs/tools/library.mjs probe                     fill in the size of every source from the files
 *   node e2e/proofs/tools/library.mjs plan                      write manifest/derived.json from sources.json
 *   node e2e/proofs/tools/library.mjs derive [--force] [--only <prefix>]
 *                                                               build the derived variants
 *   node e2e/proofs/tools/library.mjs verify [--quick]          check every file against the manifest (exit 1 on a miss)
 *   node e2e/proofs/tools/library.mjs attribution [--check]     write docs/proofs/sources.md (licenses and authors)
 *                                                               (--check writes nothing and exits 1 when the page is out of date)
 *
 * Nothing here deletes a library file: what is in it is yours to manage.
 */
import fs from 'node:fs';
import path from 'node:path';
import { download, sha256File } from './lib/http.mjs';
import { LIBRARY, MANIFESTS, REPO, derivedPath, loadDerived, loadSources, lockFile, pageOf, readJson, upsertSources, sourcePath, writeJson } from './lib/manifest.mjs';
import { contrib, toolsFor } from './lib/module.mjs';
import { derivedPlan } from './lib/plan.mjs';

const args = process.argv.slice(2);
const command = args[0] ?? 'status';
const flag = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const has = (name) => args.includes(`--${name}`);
const only = flag('only');
const MB = (n) => `${(n / 1e6).toFixed(1)} MB`;

/** Writes a generated page, or with --check says whether the page in the repository is what the manifests produce (exit 1 if not). */
function emit(file, text, command) {
  const body = `${text}\n`;
  if (has('check') && !fs.existsSync(pageOf(null, ''))) {
    console.log(`[${command}] there is no ${path.relative(REPO, file)} yet to compare`);
    return false;
  }
  if (has('check')) {
    const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (have !== body) {
      console.error(`${path.relative(REPO, file)} is out of date: run \`node e2e/proofs/tools/library.mjs ${command}\``);
      process.exit(1);
    }
    console.log(`[${command}] ${path.relative(REPO, file)} is up to date`);
    return false;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return true;
}

const lock = () => readJson(lockFile, { tools: {}, derived: {} });
const saveLock = (value) => {
  fs.mkdirSync(LIBRARY, { recursive: true });
  writeJson(lockFile, value);
};

/** What is measured of a library file: its width and height. */
export async function probe(file, entry) {
  const own = toolsFor(entry).probe;
  if (own) return own(file);
  try {
    const { default: sharp } = await import('sharp');
    const meta = await sharp(file, { failOn: 'none', limitInputPixels: false }).metadata();
    return { width: meta.width, height: meta.height };
  } catch {
    return {};
  }
}

async function fetchSources() {
  const sources = loadSources();
  let failed = 0;
  for (const entry of sources) {
    if (only && !entry.id.startsWith(only)) continue;
    if (flag('origin') && entry.origin?.type !== flag('origin')) continue;
    const file = sourcePath(entry);
    if (fs.existsSync(file) && entry.sha256) continue;
    if (!entry.origin?.url) continue;
    try {
      const got = fs.existsSync(file) ? { bytes: fs.statSync(file).size, sha256: sha256File(file) } : await download(entry.origin.url, file, { maxBytes: 300 * 1024 * 1024 });
      if (entry.sha256 && entry.sha256 !== got.sha256) {
        fs.renameSync(file, `${file}.rejected`);
        throw new Error(`SHA-256 differs from the pin (the source changed): the download is kept as ${path.basename(file)}.rejected`);
      }
      entry.bytes = got.bytes;
      entry.sha256 = got.sha256;
      Object.assign(entry, await probe(file, entry));
      console.log(`[fetch] ${entry.id}  ${MB(got.bytes)}${entry.width ? `  ${entry.width}x${entry.height}` : ''}`);
      upsertSources([entry]);
    } catch (error) {
      failed += 1;
      console.error(`[fetch] FAILED ${entry.id}: ${error.message}`);
      if (error.code === 'RATE_LIMITED') {
        // The host is limiting this client: asking for the rest of the manifest would only prolong the block. It resumes where it stopped.
        console.error('[fetch] the host is limiting requests: stopping here; run the fetch again later');
        break;
      }
    }
  }
  console.log(`[fetch] done${failed ? `, ${failed} failed` : ''}`);
  if (failed) process.exitCode = 1;
}

async function plan() {
  for (const { dir, owner } of MANIFESTS) {
    const sources = readJson(path.join(dir, 'sources.json'), []).filter((s) => s.sha256);
    const entries = owner === null ? derivedPlan(sources) : contrib.plan(sources);
    writeJson(path.join(dir, 'derived.json'), entries);
    const by = {};
    for (const e of entries) by[e.tier] = (by[e.tier] ?? 0) + 1;
    console.log(`[plan] ${entries.length} derived files (${Object.entries(by).map(([k, v]) => `${v} ${k}`).join(', ')}) -> ${path.relative(REPO, path.join(dir, 'derived.json'))}`);
  }
}

async function derive() {
  const sources = new Map(loadSources().map((s) => [s.id, s]));
  const entries = loadDerived();
  const state = lock();
  // sharp and the image recipes are loaded here, not at the top: `attribution`, `plan` and `status` need neither, and a
  // clean checkout (the scripts tests) has no node_modules in e2e/.
  const { default: sharp } = await import('sharp');
  const { runImageRecipe } = await import('./lib/recipes-image.mjs');
  const tools = (state.tools = { sharp: sharp.versions.sharp, vips: sharp.versions.vips, node: process.version });
  const added = new Set(entries.filter((e) => !only || e.id.startsWith(only)).map((e) => toolsFor(e).versions));
  for (const versions of added) Object.assign(tools, await versions?.());
  let built = 0;
  for (const entry of entries) {
    if (only && !entry.id.startsWith(only)) continue;
    const out = derivedPath(entry);
    if (fs.existsSync(out) && !has('force')) continue;
    // A base is a pinned source or an earlier derived file (a reference, a clean page).
    const from = entry.from ? (sources.get(entry.from) ?? entries.find((e) => e.id === entry.from)) : null;
    const source = from ? (from.file ? sourcePath(from) : derivedPath(from)) : null;
    if (entry.from && (!from || !fs.existsSync(source))) {
      console.error(`[derive] skip ${entry.id}: base ${entry.from} is not in the library`);
      continue;
    }
    try {
      const started = Date.now();
      await (toolsFor(entry).derive ?? runImageRecipe)(entry, { source, out });
      const bytes = fs.statSync(out).size;
      // A file built to be refused may not be an image at all: there is nothing to measure in it.
      const facts = await probe(out, entry).catch((error) => {
        if (!entry.tags.includes('negative')) throw error;
        return {};
      });
      state.derived[entry.id] = { sha256: sha256File(out), bytes, ...facts, ms: Date.now() - started };
      saveLock(state);
      built += 1;
      console.log(`[derive] ${entry.id}  ${MB(bytes)}`);
    } catch (error) {
      console.error(`[derive] FAILED ${entry.id}: ${error.message.split('\n')[0]}`);
      process.exitCode = 1;
    }
  }
  saveLock(state);
  console.log(`[derive] ${built} built`);
}

function verify() {
  const sources = loadSources();
  let missing = 0;
  let bad = 0;
  for (const entry of sources) {
    const file = sourcePath(entry);
    if (!entry.sha256) {
      console.error(`[verify] not fetched: ${entry.id}`);
      missing += 1;
    } else if (!fs.existsSync(file)) {
      console.error(`[verify] missing: ${entry.id}`);
      missing += 1;
    } else if (!has('quick') && sha256File(file) !== entry.sha256) {
      console.error(`[verify] HASH MISMATCH: ${entry.id}`);
      bad += 1;
    } else if (has('quick') && fs.statSync(file).size !== entry.bytes) {
      console.error(`[verify] SIZE MISMATCH: ${entry.id}`);
      bad += 1;
    }
  }
  const derived = loadDerived();
  const state = lock();
  // A derived file is checked against the hash `derive` recorded in lock.json when it was built (a rebuild on other tool
  // versions may differ byte for byte, which is why the lock names the tools): so a file changed or damaged since is found.
  let derivedMissing = 0;
  let derivedBad = 0;
  for (const entry of derived) {
    const file = derivedPath(entry);
    if (!fs.existsSync(file)) {
      derivedMissing += 1;
      continue;
    }
    const recorded = state.derived[entry.id];
    if (!recorded?.sha256) continue;
    if (has('quick') ? fs.statSync(file).size !== recorded.bytes : sha256File(file) !== recorded.sha256) {
      console.error(`[verify] DERIVED FILE CHANGED SINCE IT WAS BUILT: ${entry.id}`);
      derivedBad += 1;
    }
  }
  console.log(`[verify] ${sources.length} sources: ${missing} missing, ${bad} differ; ${derived.length} derived: ${derivedMissing} not built, ${derivedBad} changed since built (lock has ${Object.keys(state.derived).length})`);
  if (missing || bad || derivedBad) process.exitCode = 1;
}

function status() {
  const sources = loadSources();
  const derived = loadDerived();
  const present = (e, p) => fs.existsSync(p(e));
  const rows = new Map();
  const bump = (entry, derived, bytes, have) => {
    const key = [toolsFor(entry).name, entry.tier, derived].filter(Boolean).join(' ');
    const row = rows.get(key) ?? { n: 0, have: 0, bytes: 0 };
    row.n += 1;
    if (have) {
      row.have += 1;
      row.bytes += bytes;
    }
    rows.set(key, row);
  };
  for (const e of sources) bump(e, '', e.bytes ?? 0, present(e, sourcePath));
  for (const e of derived) bump(e, 'derived', fs.existsSync(derivedPath(e)) ? fs.statSync(derivedPath(e)).size : 0, present(e, derivedPath));
  console.log(`library: ${LIBRARY}`);
  console.log('tier'.padEnd(28), 'present/total', '  size');
  for (const [key, row] of [...rows].sort()) console.log(key.padEnd(28), `${row.have}/${row.n}`.padEnd(13), MB(row.bytes));
  contrib.status?.();
}

/** One attribution page per manifest folder. */
function attribution() {
  for (const { dir, owner } of MANIFESTS) {
    const manifest = path.join(dir, 'sources.json');
    const title = owner === null ? '# Library sources and attributions' : contrib.sourcesTitle;
    attributionPage(readJson(manifest, []).filter((s) => s.sha256), title, path.relative(REPO, manifest).split(path.sep).join('/'), pageOf(owner, 'sources.md'));
  }
}

function attributionPage(sources, title, manifest, page) {
  const bare = sources.filter((s) => !s.origin?.url || !s.license?.name || !s.license?.author);
  if (!sources.length || bare.length) throw new Error(`${manifest}: ${sources.length ? `no address, license or author for ${bare.map((s) => s.id).join(', ')}` : 'no pinned source'}`);
  const lines = [
    title,
    '',
    `Generated by \`node e2e/proofs/tools/library.mjs attribution\` from \`${manifest}\`: do not edit by hand.`,
    'Every public file the proof library holds, where it came from, who made it, its license and the SHA-256 of the bytes the proofs ran on.',
    'The library itself is not in git (e2e/proofs/README.md); this list is how it is rebuilt and credited.',
    '',
  ];
  const groups = new Map();
  for (const s of sources) {
    const key = s.origin?.type ?? 'other';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const titles = { 'wikimedia-commons': 'Wikimedia Commons', nasa: 'NASA', usfws: 'U.S. Fish and Wildlife Service', usgs: 'U.S. Geological Survey', ...contrib.originTitles };
  const esc = (t) => String(t ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  for (const [type, list] of [...groups].sort()) {
    lines.push(`## ${titles[type] ?? type}`, '', `${list.length} files.`, '', '| Id | What | Author | License | SHA-256 | Size |', '| -- | ---- | ------ | ------- | ------- | ---- |');
    for (const s of list.sort((a, b) => a.id.localeCompare(b.id))) {
      const address = s.origin.page ?? s.origin.url;
      const [text, link] = s.origin.title ? [s.origin.title.replace(/^File:/, ''), address] : (toolsFor(s).credit?.(s) ?? [s.id, address]);
      const what = `[${esc(text)}](${link})`;
      const license = s.license?.url ? `[${esc(s.license.name)}](${s.license.url})` : esc(s.license?.name);
      lines.push(`| ${s.id} | ${what} | ${esc(s.license?.author).slice(0, 80)} | ${license} | \`${s.sha256.slice(0, 12)}\` | ${MB(s.bytes)} |`);
    }
    lines.push('');
  }
  const written = emit(page, lines.join('\n'), 'attribution');
  console.log(`[attribution] ${sources.length} sources${written ? ` -> ${path.relative(REPO, page)}` : ', each with its author and license'}`);
}

async function probeSources() {
  const sources = loadSources().filter((s) => s.sha256);
  const own = new Set(readJson(path.join(MANIFESTS[0].dir, 'sources.json'), []).map((s) => s.id));
  let n = 0;
  for (const s of sources) {
    const file = sourcePath(s);
    if (!fs.existsSync(file)) continue;
    // An image past the app's limits (10,000 px a side, 50 MP) must be refused: say so in the manifest, once.
    if (own.has(s.id) && s.width && !s.expect && (s.width > 10000 || s.height > 10000 || s.width * s.height > 50e6)) {
      s.expect = { refused: ['dimension_too_large', 'too_many_pixels'] };
      s.tags = [...s.tags.filter((t) => t !== 'over-limit'), 'over-limit'];
      upsertSources([s]);
      n += 1;
    }
    const { isProbed = () => s.width, note } = toolsFor(s);
    if (isProbed(s)) continue;
    const info = await probe(file, s);
    Object.assign(s, info);
    note?.(s);
    upsertSources([s]);
    n += 1;
  }
  console.log(`[probe] ${n} sources probed`);
}

const commands = { status, fetch: fetchSources, probe: probeSources, plan, derive, verify, attribution, ...contrib.commands?.(emit) };
if (!commands[command]) {
  console.error(`unknown command "${command}": ${Object.keys(commands).join(', ')}`);
  process.exit(2);
}
await commands[command]();
