// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The license text on a platform whose installer has no screen for it (the Linux .deb): shown once at first launch, and
 * again only when the text changes. What is kept is `<userData>/terms-accepted.json`: `{sha256, acceptedAt}`. Pure and
 * unit tested; `terms-window.ts` shows the text. The text's content is never logged, only its hash.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP_NAME } from './branding';

export const ACCEPTANCE_FILE = 'terms-accepted.json';
const MAX_TEXT = 256 * 1024;
const MAX_RECORD = 1024;

export interface Acceptance {
  sha256: string;
  acceptedAt: string;
}

/** The words around the text, which lie beside it in the package (`terms.json`). */
export interface TermsWords {
  title: string;
  lead: string;
  continue: string;
  quit: string;
}

export function readWords(file: string): TermsWords {
  const words = JSON.parse(readTerms(file)) as Record<string, unknown>;
  const word = (name: string): string => {
    const value = words[name];
    if (typeof value !== 'string' || !value) throw new Error(`the terms have no "${name}"`);
    return value;
  };
  return {
    title: word('title'),
    lead: word('lead'),
    continue: word('continue'),
    quit: word('quit'),
  };
}

export function termsHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** A text file a package carries (`<resources>/terms.txt`, the license). Refuses a link, a non-file or an oversized file. */
export function readTerms(file: string): string {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.size === 0 || info.size > MAX_TEXT) {
    throw new Error('the terms text is missing or not a plain file');
  }
  return fs.readFileSync(file, 'utf8');
}

/** The saved acceptance, or null when there is none, it is not a plain file, or it is not what we wrote. */
export function readAcceptance(file: string): Acceptance | null {
  try {
    const info = fs.lstatSync(file);
    // A symlink in the profile folder is never followed: it could point anywhere.
    if (!info.isFile() || info.size > MAX_RECORD) return null;
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof value !== 'object' || value === null) return null;
    const { sha256, acceptedAt } = value as Record<string, unknown>;
    if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    if (typeof acceptedAt !== 'string' || Number.isNaN(Date.parse(acceptedAt))) return null;
    return { sha256, acceptedAt };
  } catch {
    return null;
  }
}

/** True until the person has gone on from exactly this text. */
export function needsAcceptance(text: string, file: string): boolean {
  return readAcceptance(file)?.sha256 !== termsHash(text);
}

/** Records that they have (atomically). Refuses to write through a link; returns false then. */
export function writeAcceptance(file: string, text: string, now: Date = new Date()): boolean {
  try {
    const existing = fs.lstatSync(file, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) return false;
  } catch {
    return false;
  }
  const record: Acceptance = { sha256: termsHash(text), acceptedAt: now.toISOString() };
  const part = path.join(path.dirname(file), `.terms-${randomBytes(6).toString('hex')}.part`);
  try {
    fs.writeFileSync(part, `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o600 });
    fs.renameSync(part, file);
    return true;
  } catch {
    fs.rmSync(part, { force: true });
    return false;
  }
}

export type TermsAction = 'continue' | 'quit';

/** The two links the dialog's page carries; anything else a click or script asks for is refused. */
export const CONTINUE_URL = 'imageprep-terms:continue';
export const QUIT_URL = 'imageprep-terms:quit';

export function termsAction(url: string): TermsAction | null {
  if (url === CONTINUE_URL) return 'continue';
  if (url === QUIT_URL) return 'quit';
  return null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * A static page with no script: the text in a scrolling box and two links styled as buttons. The CSP allows only inline
 * style, so nothing can load or run. The colors are the brand navy and blue.
 */
export function termsPage(text: string, words: TermsWords): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(words.title)}</title>
<style>
html,body{height:100%;margin:0}
body{display:flex;flex-direction:column;font:14px system-ui,sans-serif;color:#1c1c1c;background:#fff}
h1{margin:0;padding:14px 20px;font-size:17px;color:#fff;background:#1c3856}
p{margin:12px 20px 0}
pre{flex:1;margin:12px 20px;padding:12px;overflow:auto;white-space:pre-wrap;font:13px/1.45 ui-monospace,monospace;border:1px solid #bbb;border-radius:4px}
nav{display:flex;justify-content:flex-end;gap:10px;padding:0 20px 16px}
a{padding:8px 22px;border-radius:4px;text-decoration:none;font-weight:600;border:1px solid #056da8;color:#056da8}
a.primary{color:#fff;background:#056da8}
a:focus{outline:3px solid #056da8;outline-offset:2px}
</style></head><body>
<h1>${escapeHtml(APP_NAME)}</h1>
<p>${escapeHtml(words.lead)}</p>
<pre tabindex="0">${escapeHtml(text)}</pre>
<nav><a id="quit" href="${QUIT_URL}">${escapeHtml(words.quit)}</a><a id="continue" class="primary" href="${CONTINUE_URL}">${escapeHtml(words.continue)}</a></nav>
</body></html>`;
}
