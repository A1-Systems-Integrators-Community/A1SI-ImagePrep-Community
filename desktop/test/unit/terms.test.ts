// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The license at Linux' first launch: what is remembered of it, its refusals, and the dialog's page. */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_FILE,
  needsAcceptance,
  readAcceptance,
  readTerms,
  readWords,
  termsAction,
  termsHash,
  termsPage,
  writeAcceptance,
} from '../../src/terms';

let dir = '';
let file = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'imageprep-terms-'));
  file = path.join(dir, ACCEPTANCE_FILE);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const TEXT = 'LICENSE v1\nCopy it.\n';
const WORDS = { title: 'A <title>', lead: 'Read & go on.', continue: 'Go on', quit: 'Leave' };
const BUILD = path.resolve(__dirname, '../../build.generated');

describe('acceptance', () => {
  it('is needed when nothing was saved', () => {
    expect(needsAcceptance(TEXT, file)).toBe(true);
  });

  it('is remembered for the same text and asked again for a changed one', () => {
    expect(writeAcceptance(file, TEXT, new Date('2026-12-16T10:00:00Z'))).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      sha256: termsHash(TEXT),
      acceptedAt: '2026-12-16T10:00:00.000Z',
    });
    expect(needsAcceptance(TEXT, file)).toBe(false);
    expect(needsAcceptance(`${TEXT}One more clause.\n`, file)).toBe(true);
    // no temporary file is left beside it
    expect(readdirSync(dir)).toEqual([ACCEPTANCE_FILE]);
  });

  it('treats a corrupt, foreign or oversized file as not accepted', () => {
    for (const body of [
      '{not json',
      'null',
      '[]',
      JSON.stringify({ sha256: 'abc', acceptedAt: '2026-12-16T10:00:00Z' }),
      JSON.stringify({ sha256: termsHash(TEXT), acceptedAt: 'yesterday' }),
      JSON.stringify({ sha256: termsHash(TEXT) }),
      JSON.stringify({
        sha256: termsHash(TEXT),
        acceptedAt: '2026-12-16T10:00:00Z',
        pad: 'x'.repeat(2000),
      }),
    ]) {
      writeFileSync(file, body);
      expect(readAcceptance(file), body.slice(0, 30)).toBeNull();
      expect(needsAcceptance(TEXT, file)).toBe(true);
    }
  });

  it('does not follow a symlink when reading', () => {
    const real = path.join(dir, 'elsewhere.json');
    writeAcceptance(real, TEXT);
    symlinkSync(real, file);
    expect(readAcceptance(file)).toBeNull();
    expect(needsAcceptance(TEXT, file)).toBe(true);
  });

  it('does not write through a symlink or over a directory', () => {
    const target = path.join(dir, 'target.txt');
    writeFileSync(target, 'keep');
    symlinkSync(target, file);
    expect(writeAcceptance(file, TEXT)).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('keep');
    rmSync(file);
    symlinkSync(path.join(dir, 'nowhere'), file); // a dangling link
    expect(writeAcceptance(file, TEXT)).toBe(false);
    expect(existsSync(path.join(dir, 'nowhere'))).toBe(false);
  });

  it('writes nothing when the folder is missing', () => {
    expect(writeAcceptance(path.join(dir, 'missing', ACCEPTANCE_FILE), TEXT)).toBe(false);
  });
});

describe('the text', () => {
  it('reads a plain file and refuses a missing, empty or linked one', () => {
    const text = path.join(dir, 'terms.txt');
    writeFileSync(text, TEXT);
    expect(readTerms(text)).toBe(TEXT);
    writeFileSync(path.join(dir, 'empty.txt'), '');
    expect(() => readTerms(path.join(dir, 'empty.txt'))).toThrow();
    expect(() => readTerms(path.join(dir, 'none.txt'))).toThrow();
    symlinkSync(text, path.join(dir, 'link.txt'));
    expect(() => readTerms(path.join(dir, 'link.txt'))).toThrow();
  });

  it('is the committed license text, which the page carries whole', () => {
    const real = readTerms(path.join(BUILD, 'terms.txt'));
    expect(real.length).toBeGreaterThan(1000);
    expect(termsHash(real)).toMatch(/^[0-9a-f]{64}$/);
    const page = termsPage(real, readWords(path.join(BUILD, 'terms.json')));
    expect(page).toContain('Apache License');
    expect(page).toContain('END OF TERMS AND CONDITIONS');
    expect(page).toContain('ImagePrep is free software under this license.');
    expect(page).toContain('>Continue</a>');
    expect(page).toContain('>Quit</a>');
  });

  it('has all its words, or the app says that the installation is not whole', () => {
    const file = path.join(dir, 'terms.json');
    writeFileSync(file, JSON.stringify({ ...WORDS, more: 1 }));
    expect(readWords(file)).toEqual(WORDS);
    for (const body of ['{', '{}', JSON.stringify({ ...WORDS, quit: 5 })]) {
      writeFileSync(file, body);
      expect(() => readWords(file), body).toThrow();
    }
  });
});

describe('the dialog page', () => {
  it('has no script, a closed CSP, and escapes the text', () => {
    const page = termsPage('<script>alert(1)</script> & "x"', WORDS);
    expect(page).not.toMatch(/<script/i);
    expect(page).toContain("default-src 'none'");
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;');
    expect(page).toContain('<title>A &lt;title&gt;</title>');
    expect(page).toContain('<p>Read &amp; go on.</p>');
    expect(page).toContain('href="imageprep-terms:continue">Go on</a>');
    expect(page).toContain('href="imageprep-terms:quit">Leave</a>');
  });

  it('uses the brand colors', () => {
    const page = termsPage(TEXT, WORDS);
    expect(page).toContain('#1c3856');
    expect(page).toContain('#056da8');
  });

  it('reads only its own two links as an answer', () => {
    expect(termsAction('imageprep-terms:continue')).toBe('continue');
    expect(termsAction('imageprep-terms:quit')).toBe('quit');
    for (const url of [
      'imageprep-terms:continue?x',
      'https://example.com/',
      'app://imageprep/',
      'file:///etc/passwd',
      '',
    ]) {
      expect(termsAction(url)).toBeNull();
    }
  });
});
