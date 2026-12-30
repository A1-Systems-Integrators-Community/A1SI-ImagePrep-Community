// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Where the proof library's files are and how its manifests are read and written. Shared by the CLI, the curation
// tools and the recipes. The library itself is not in git: PROOF_LIBRARY_DIR moves it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROOFS = path.resolve(here, '..', '..');
export const REPO = path.resolve(PROOFS, '..', '..');
export const LIBRARY = process.env.PROOF_LIBRARY_DIR ? path.resolve(process.env.PROOF_LIBRARY_DIR) : path.join(PROOFS, 'library');

/** Where a module's folder has what it adds to these tools (module.mjs). */
export const CONTRIB = path.join('tools', 'contrib.mjs');
const modules = fs.readdirSync(PROOFS).filter((name) => fs.existsSync(path.join(PROOFS, name, CONTRIB)));
if (modules.length > 1) throw new Error(`the proofs take one module: ${modules.join(', ')}`);
/** The name of the module's folder; null where there is none. */
export const MODULE = modules[0] ?? null;

export const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
export const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

/**
 * The manifest folders, this one first and then the module's: where each is, and whose it is (null: these proofs).
 */
export const MANIFESTS = [null, ...(MODULE ? [MODULE] : [])].map((owner) => ({ owner, dir: path.join(PROOFS, owner ?? '', 'manifest') }));

/** The entries of one manifest file, folder after folder. */
export const readManifests = (name) => MANIFESTS.flatMap(({ dir }) => readJson(path.join(dir, name), []));

/** Where the generated pages go: the module's in a folder of its own. */
export const pageOf = (owner, name) => path.join(REPO, 'docs', 'proofs', owner ?? '', name);

export const lockFile = path.join(LIBRARY, 'lock.json');

/** sources.json plus any seed not yet in it (a seed becomes a source when it is fetched and pinned). */
export function loadSources() {
  const sources = readManifests('sources.json');
  const have = new Set(sources.map((s) => s.id));
  for (const seed of readManifests('seeds.json')) {
    if (!have.has(seed.id)) sources.push({ ...seed, file: `sources/${seed.id}.${seed.ext}`, sha256: null, bytes: null });
  }
  return sources;
}

/**
 * Writes `entries` into sources.json by id (an existing id is replaced where it is, a new one is appended to the
 * manifest that has its seed or its bucket) and keeps everything else as the files have it now: the curation and the fetch
 * may run side by side, each adding its own entries.
 */
export function upsertSources(entries) {
  const files = MANIFESTS.map(({ dir }) => ({ dir, file: path.join(dir, 'sources.json'), changed: false }));
  for (const f of files) {
    f.entries = readJson(f.file, []);
    f.expects = (entry) => readJson(path.join(f.dir, 'seeds.json'), []).some((s) => s.id === entry.id) || readJson(path.join(f.dir, 'buckets.json'), { buckets: [] }).buckets.some((b) => b.id === entry.bucket);
  }
  for (const entry of entries) {
    // `ext` is a seed's hint only.
    const { ext, ...rest } = entry;
    const holder = files.find((f) => f.entries.some((s) => s.id === rest.id));
    const target = holder ?? files.find((f) => f.expects(rest));
    if (!target) throw new Error(`no manifest has a seed or a bucket for ${rest.id}`);
    const at = target.entries.findIndex((s) => s.id === rest.id);
    if (at >= 0) target.entries[at] = rest;
    else target.entries.push(rest);
    target.changed = true;
  }
  for (const f of files.filter((x) => x.changed)) writeJson(f.file, f.entries);
}

export const loadDerived = () => readManifests('derived.json');
export const absolute = (relative) => path.join(LIBRARY, relative);
export const sourcePath = (entry) => absolute(entry.file);
export const derivedPath = (entry) => absolute(`derived/${entry.id}.${entry.ext}`);
