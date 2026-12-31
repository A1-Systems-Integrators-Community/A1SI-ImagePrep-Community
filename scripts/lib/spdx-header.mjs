// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The file header of every source file: three SPDX lines, or more for a file that follows another project's, in the
// comment syntax of the file, after any shebang. This module is the one place that says what they are and which files
// carry them; scripts/spdx.mjs applies and checks them, and the generators (engine/packages/contract/scripts,
// frontend/scripts) import `headerLines` so a regenerated file keeps its header.
//
// A file that follows another project's source says so in the same block: `Apache-2.0 AND <their license>` in the first
// line, and their copyright lines, as their source gives them, after ours. Those are written by hand; the check accepts
// them and rewriting a header keeps them. engine/notices/components.json lists the same files (engine/test/notices.test.ts).
//
// To change the copyright holder, change HOLDER here and run `make spdx`, nothing else.
import path from 'node:path';

export const LICENSE_ID = 'Apache-2.0';
export const HOLDER = '2025-2026 A1 Systems Integrators LLC';
export const CONTRIBUTOR = 'Ronald Redmer <rredmer@a1si.com>';

// (REUSE must not read the tags below as this file's own header.)
// REUSE-IgnoreStart
const LICENSE_TAG = 'SPDX-License-Identifier:';
const HOLDER_TAG = 'SPDX-FileCopyrightText:';
const CONTRIBUTOR_TAG = 'SPDX-FileContributor:';
// REUSE-IgnoreEnd

/** The tag lines, without any comment syntax: three, and one more for each other holder or contributor. */
const tagsOf = (license, others, contributors) => [
  `${LICENSE_TAG} ${license}`,
  ...[HOLDER, ...others].map((holder) => `${HOLDER_TAG} ${holder}`),
  ...[CONTRIBUTOR, ...contributors].map((name) => `${CONTRIBUTOR_TAG} ${name}`),
];

const SLASH = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx']);
const HASH = new Set(['.sh', '.py', '.yml', '.yaml', '.ps1', '.mk', '.nsh']);
const REM = new Set(['.cmd', '.bat']);
const HTML = new Set(['.html', '.htm']);

/**
 * Files that carry no header although their extension would, because their bytes are pinned by a hash, are third-party
 * output or are data. REUSE.toml covers those.
 */
const EXEMPT = [
  // Django's list of common passwords (BSD-3-Clause), encoded; its own notice stays.
  'engine/packages/auth/src/common-passwords.ts',
];
const EXEMPT_PREFIXES = [
  'engine/conformance/', // recorded traces, goldens and vectors; the two tests inside are headed below
  'engine/notices/', // third-party license texts
  'node_modules/',
];
// The same two folders of one package.
const EXEMPT_PACKAGE_DATA = /^engine\/[^/]+\/[^/]+\/(conformance|notices)\//;
// The two tests under engine/conformance/test are ours and are headed.
const HEADED_EXCEPTIONS = ['engine/conformance/test/'];

/** The comment style of a repository-relative path, or null when the file is not one that carries a header. */
export function styleOf(rel) {
  const posix = rel.split(path.sep).join('/');
  if (EXEMPT.includes(posix) || EXEMPT_PACKAGE_DATA.test(posix)) return null;
  // A tool's own folder (its settings, not the product); the workflows are ours
  if (posix.startsWith('.') && posix.includes('/') && !posix.startsWith('.github/')) return null;
  if (EXEMPT_PREFIXES.some((p) => posix.startsWith(p)) && !HEADED_EXCEPTIONS.some((p) => posix.startsWith(p)))
    return null;
  const base = path.posix.basename(posix);
  if (/^(GNUm|[Mm])akefile$/.test(base)) return 'hash';
  const ext = path.posix.extname(base);
  if (SLASH.has(ext)) return 'slash';
  if (HASH.has(ext)) return 'hash';
  if (REM.has(ext)) return 'rem';
  if (HTML.has(ext)) return 'html';
  return null;
}

const PREFIX = { slash: '//', hash: '#', rem: 'rem' };

/** The header as lines for a style (the HTML style is one comment), with the other holders and contributors it names. */
export function headerLines(style, license = LICENSE_ID, others = [], contributors = []) {
  const tags = tagsOf(license, others, contributors);
  if (style === 'html') return ['<!--', ...tags, '-->'];
  return tags.map((t) => `${PREFIX[style]} ${t}`);
}

const isTagLine = (line, style) => {
  if (style === 'html') return /^SPDX-[A-Za-z-]+:/.test(line);
  return line.startsWith(`${PREFIX[style]} SPDX-`);
};

/** The line the header goes at: after a shebang, or after `@echo off`, or after an XML declaration. */
function insertionPoint(lines, style) {
  if (lines[0]?.startsWith('#!')) return 1;
  if (style === 'rem' && /^@echo off\s*$/i.test(lines[0] ?? '')) return 1;
  return 0;
}

/** Where the existing SPDX block is, as [from, to) in `lines`, searching only the top of the file; or null. */
function findBlock(lines, style) {
  const limit = Math.min(lines.length, 12);
  for (let i = 0; i < limit; i += 1) {
    if (!isTagLine(lines[i], style)) continue;
    let from = i;
    let to = i;
    while (to < lines.length && isTagLine(lines[to], style)) to += 1;
    if (style === 'html') {
      if (lines[from - 1]?.trim() === '<!--') from -= 1;
      if (lines[to]?.trim() === '-->') to += 1;
    }
    return [from, to];
  }
  return null;
}

/** Our own copyright line, today's or an earlier one (other years). */
const isOurs = (holder) => holder === HOLDER || /^[\d-]+ A1 Systems Integrators LLC$/.test(holder);

/**
 * What a file's own block says of other projects: the license expression, with theirs after `license`, and every
 * copyright and contributor line that is not ours. Nobody else's line is ever dropped.
 */
function recordedIn(block, license) {
  const values = (tag) =>
    block.filter((line) => line.includes(tag)).map((line) => line.slice(line.indexOf(tag) + tag.length).trim());
  const others = values(HOLDER_TAG).filter((holder) => !isOurs(holder));
  const contributors = values(CONTRIBUTOR_TAG).filter((name) => name !== CONTRIBUTOR);
  const found = values(LICENSE_TAG).join(' AND ');
  let expression = found;
  if (found !== license && !found.startsWith(`${license} AND `)) {
    // another license: with nobody else named it is only a stale header of ours, else it is theirs and is kept
    if (!found || !others.length) expression = license;
    else expression = `${license} AND ${/ OR /.test(found) ? `(${found})` : found}`;
  }
  return { expression, others, contributors };
}

const split = (text) => {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = bom ? text.slice(1) : text;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  return { bom, eol, lines };
};

/** `ok`, `missing` (no SPDX block), `stale` (a block that is not today's), or `exempt`. */
export function status(text, rel, license = LICENSE_ID) {
  const style = styleOf(rel);
  if (!style) return 'exempt';
  const { lines } = split(text);
  const block = findBlock(lines, style);
  if (block) {
    const have = lines.slice(block[0], block[1]);
    const { expression, others, contributors } = recordedIn(have, license);
    const want = headerLines(style, expression, others, contributors);
    return want.length === have.length && want.every((l, i) => l === have[i]) ? 'ok' : 'stale';
  }
  return 'missing';
}

/** The text with today's header: a stale one replaced (what it says of other projects kept), a missing one added. Idempotent. */
export function apply(text, rel, license = LICENSE_ID) {
  const style = styleOf(rel);
  if (!style) return text;
  const { bom, eol, lines } = split(text);
  const block = findBlock(lines, style);
  if (block) {
    const { expression, others, contributors } = recordedIn(lines.slice(block[0], block[1]), license);
    lines.splice(block[0], block[1] - block[0], ...headerLines(style, expression, others, contributors));
  } else {
    const header = headerLines(style, license);
    const at = insertionPoint(lines, style);
    const next = lines[at];
    lines.splice(at, 0, ...header, ...(next === undefined || next === '' ? [] : ['']));
  }
  return bom + lines.join(eol);
}
