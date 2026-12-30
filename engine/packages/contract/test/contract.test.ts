// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HttpError, WORKER_KINDS, errorCodes, refusal, routes, systemClock } from '../src/index.js';
// @ts-expect-error the generator is plain JavaScript beside the package, not part of it
import { generate } from '../scripts/generate.mjs';
import { SPACE_CLASS, isSpaceChar, trimSpace } from '../src/coerce.js';

const file = (name: string) => new URL(`../${name}`, import.meta.url);
const json = (name: string) => JSON.parse(readFileSync(file(name), 'utf8'));
const generated = (name: string) => readFileSync(file(`src/generated/${name}`), 'utf8');

describe('the generated error table', () => {
  it('equals what the generator makes from errors.json', () => {
    const out = generate(json('errors.json')) as Record<string, string>;
    expect(out['errors.ts']).toBe(generated('errors.ts'));
  });
});

describe('openapi.json', () => {
  const doc = json('openapi.json') as {
    paths: Record<string, Record<string, { operationId: string }>>;
    components: { schemas: Record<string, unknown> };
  };

  it('names every operation once', () => {
    const ids = Object.values(doc.paths).flatMap((item) =>
      Object.values(item).map((op) => op.operationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('refers only to schemas that exist', () => {
    const names = new Set(Object.keys(doc.components.schemas));
    const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g)];
    expect(refs.length).toBeGreaterThan(0);
    for (const [, name] of refs) expect(names.has(name!), name).toBe(true);
  });
});

describe('the error table', () => {
  const table = json('errors.json');

  it('has a status for every code that is sent, and the gate and session codes', () => {
    for (const [code, e] of Object.entries(errorCodes)) {
      if (code === 'refused_before_decoding') expect(e.statuses).toEqual([]);
      else if (e.statuses.length === 0)
        expect(table.codes[code].note, `${code} has no status and no note`).toBeTruthy();
    }
    expect(errorCodes.launch_refused.statuses).toEqual([403]);
    expect(errorCodes.session_expired.statuses).toEqual([401]);
    expect(errorCodes.too_many_attempts.extra).toEqual(['retry_after']);
  });

  it('matches the codes errors.json lists', () => {
    expect(Object.keys(errorCodes).sort()).toEqual(Object.keys(json('errors.json').codes).sort());
  });
});

describe('HttpError', () => {
  it('builds the body: detail, code, then the extras', () => {
    const e = refusal(
      429,
      'too_many_attempts',
      'Wait.',
      { retry_after: 7 },
      { 'Retry-After': '7' },
    );
    expect(Object.keys(e.body())).toEqual(['detail', 'code', 'retry_after']);
    expect(e.status).toBe(429);
    expect(e.headers['Retry-After']).toBe('7');
  });

  it('omits the code from a plain refusal', () => {
    expect(new HttpError(404, null, 'Not found.').body()).toEqual({ detail: 'Not found.' });
  });

  it('refuses a status the table does not list for the code', () => {
    expect(() => refusal(500, 'wrong_password', 'x')).toThrow(/not sent with status 500/);
  });
});

describe('the interfaces', () => {
  it('fix the worker kinds and a clock', () => {
    expect(WORKER_KINDS).toEqual(['parse', 'pipeline', 'upscale']);
    expect(Math.abs(systemClock.now().getTime() - Date.now())).toBeLessThan(1000);
  });
});

describe('the hand-written route schemas', () => {
  it('apply the field defaults and limits', () => {
    expect(routes.SetupRequest.parse({ password_protected: false })).toEqual({
      password_protected: false,
      password: '',
      name: '',
    });
    expect(
      routes.SetupRequest.safeParse({ password_protected: true, name: 'x'.repeat(101) }).success,
    ).toBe(false);
    expect(routes.PasswordRequest.parse({ new_password: null }).new_password).toBeNull();
    expect(routes.SettingsRequest.safeParse({ idle_minutes: 0 }).success).toBe(false);
    expect(routes.SettingsRequest.safeParse({ idle_minutes: 240 }).success).toBe(true);
  });
});

describe('trimSpace: Unicode whitespace and the U+001C to U+001F separators', () => {
  // the regex it replaced, kept as the reference on short strings
  const reference = (s: string) =>
    s.replace(new RegExp(`^[${SPACE_CLASS}]+|[${SPACE_CLASS}]+$`, 'gu'), '');

  it('agrees with the reference on every short string over a mixed alphabet', () => {
    const alphabet = [
      ' ',
      '\t',
      '\u001c',
      '\u001f',
      '\u0085',
      '\u00a0',
      '\u3000',
      '\ufeff',
      '\u200b',
      'a',
      '\u{1F600}',
    ];
    const strings: string[] = [''];
    for (let len = 1; len <= 4; len++) {
      const next: string[] = [];
      for (const s of strings)
        if ([...s].length === len - 1) for (const c of alphabet) next.push(s + c);
      strings.push(...next);
    }
    for (const s of strings) expect(trimSpace(s), JSON.stringify(s)).toBe(reference(s));
    // and isSpaceChar is the class, code unit by code unit, over the whole BMP
    const cls = new RegExp(`^[${SPACE_CLASS}]$`, 'u');
    for (let code = 0; code < 0x10000; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      expect(isSpaceChar(code), code.toString(16)).toBe(cls.test(String.fromCharCode(code)));
    }
  });

  it('is linear: four times the spaces take about four times as long, not sixteen', () => {
    // The regex took 1.2 s on 40,000 inner spaces (quadratic). A ratio, not a wall clock (a 2 s bound flaked at 2.2 s
    // under CI's coverage): linear gives about 4, quadratic about 16. Best of three runs of each size, each five passes
    // over inner, outer and all-space text; the small size first, so the warm-up counts against it.
    const inputs = (n: number) => [
      `a${' '.repeat(n)}b`,
      `${' '.repeat(n)}a${String.fromCharCode(0x3000).repeat(n)}`,
      ' '.repeat(n),
    ];
    const best = (n: number) => {
      const texts = inputs(n);
      let fastest = Infinity;
      for (let run = 0; run < 3; run++) {
        const start = performance.now();
        for (let pass = 0; pass < 5; pass++) for (const text of texts) trimSpace(text);
        fastest = Math.min(fastest, performance.now() - start);
      }
      return fastest;
    };
    const [inner, outer, spaces] = inputs(200_000);
    expect(trimSpace(inner!)).toBe(inner);
    expect(trimSpace(outer!)).toBe('a');
    expect(trimSpace(spaces!)).toBe('');
    const n = 200_000;
    const small = best(n);
    const large = best(4 * n);
    expect(large / small).toBeLessThan(8);
  });
});
