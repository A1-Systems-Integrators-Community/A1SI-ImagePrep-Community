// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The file header of every source file: three SPDX lines in the
// comment syntax of the file, after any shebang. This module is the one place that says what they are and which files
// carry them; scripts/spdx.mjs applies and checks them, and the generators (engine/packages/contract/scripts,
// frontend/scripts) import `headerLines` so a regenerated file keeps its header.
//
// To change the copyright holder, change HOLDER here and run `make spdx`, nothing else.
import path from 'node:path';

export const LICENSE_ID = 'Apache-2.0';
export const HOLDER = '2025-2026 A1 Systems Integrators LLC';
export const CONTRIBUTOR = 'Ronald Redmer <rredmer@a1si.com>';

/** The three tag lines, without any comment syntax. (REUSE must not read them as this file's own header.) */
// REUSE-IgnoreStart
const tagsOf = (license) => [
  `SPDX-License-Identifier: ${license}`,
  `SPDX-FileCopyrightText: ${HOLDER}`,
  `SPDX-FileContributor: ${CONTRIBUTOR}`,
];
// REUSE-IgnoreEnd

const SLASH = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx']);
const HASH = new Set(['.sh', '.py', '.yml', '.yaml', '.ps1', '.mk']);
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
  'engine/notices/', // third-party licence texts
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

/** The header as lines for a style (the HTML style is one comment). */
export function headerLines(style, license = LICENSE_ID) {
  const tags = tagsOf(license);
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
    const want = headerLines(style, license);
    const have = lines.slice(block[0], block[1]);
    return want.length === have.length && want.every((l, i) => l === have[i]) ? 'ok' : 'stale';
  }
  return 'missing';
}

/** The text with today's header: a stale one replaced, a missing one added. Idempotent. */
export function apply(text, rel, license = LICENSE_ID) {
  const style = styleOf(rel);
  if (!style) return text;
  const { bom, eol, lines } = split(text);
  const header = headerLines(style, license);
  const block = findBlock(lines, style);
  if (block) {
    lines.splice(block[0], block[1] - block[0], ...header);
  } else {
    const at = insertionPoint(lines, style);
    const next = lines[at];
    lines.splice(at, 0, ...header, ...(next === undefined || next === '' ? [] : ['']));
  }
  return bom + lines.join(eol);
}
