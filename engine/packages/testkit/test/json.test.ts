// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import {
  diffJson,
  getPath,
  Normalizer,
  parsePath,
  pickPaths,
  removePaths,
  sortArrays,
  type Json,
} from '../src/index.js';

const doc: Json = {
  a: {
    b: [
      { id: 'x', n: 2 },
      { id: 'y', n: 1 },
    ],
    c: 5,
  },
  created_at: 'now',
  results: [
    { created_at: 1, name: 'b' },
    { created_at: 2, name: 'a' },
  ],
};

describe('paths', () => {
  it('parses keys, indexes, wildcards and deep keys, and refuses the rest', () => {
    expect(parsePath('$')).toEqual([]);
    expect(parsePath('$.a[0].*[*]..k')).toHaveLength(5);
    expect(() => parsePath('a.b')).toThrow(/start with/);
    expect(() => parsePath('$.a b')).toThrow(/bad path/);
  });

  it('reads plain paths and returns undefined for the absent', () => {
    expect(getPath(doc, '$.a.b[1].id')).toBe('y');
    expect(getPath(doc, '$.a.zzz')).toBeUndefined();
    expect(getPath(doc, '$.a.b.id')).toBeUndefined();
    expect(getPath(doc, '$.a.c.d')).toBeUndefined();
    expect(getPath(doc, '$.results.x')).toBeUndefined();
    expect(getPath(doc, '$.a[0]')).toBeUndefined();
    expect(() => getPath(doc, '$.a.*')).toThrow(/plain path/);
  });

  it('removes by key, wildcard and depth without touching the original', () => {
    const out = removePaths(doc, [
      '$.created_at',
      '$.results[*].created_at',
      '$..n',
      '$.a.b[0].id',
    ]) as { created_at?: string; results: unknown; a: { b: unknown } };
    expect(out.created_at).toBeUndefined();
    expect(out.results).toEqual([{ name: 'b' }, { name: 'a' }]);
    expect(out.a.b).toEqual([{}, { id: 'y' }]);
    expect(doc).toHaveProperty('created_at', 'now');
    expect(removePaths([1, 2], ['$[0]'])).toEqual(['<ignored>', 2]);
    expect(removePaths(doc, ['$'])).toBe('<ignored>');
    expect(removePaths(doc, ['$.a.*.*'])).toBeDefined();
  });

  it('picks values, marking the absent', () => {
    expect(pickPaths(doc, ['$.a.c', '$.nope'])).toEqual({ '$.a.c': 5, '$.nope': '<absent>' });
  });

  it('sorts arrays by a key (or by value) on the path', () => {
    const out = sortArrays(doc, [{ path: '$.results', by: 'name' }]) as {
      results: { name: string }[];
    };
    expect(out.results.map((r) => r.name)).toEqual(['a', 'b']);
    expect(sortArrays([3, 1, 2] as Json, [{ path: '$', by: 'x' }])).toEqual([1, 2, 3]);
    expect(
      sortArrays([{ k: 1 }, { k: 0 }, { other: 1 }] as Json, [{ path: '$', by: 'k' }]),
    ).toEqual([{ k: 0 }, { k: 1 }, { other: 1 }]);
    expect(sortArrays({ x: 'not a list' }, [{ path: '$.x', by: 'k' }])).toEqual({
      x: 'not a list',
    });
    expect(sortArrays([['b'], ['a']] as Json, [{ path: '$', by: 'k' }])).toEqual([['a'], ['b']]);
  });
});

describe('diffJson', () => {
  it('is empty for equal values and names every kind of difference', () => {
    expect(diffJson(doc, structuredClone(doc))).toEqual([]);
    expect(diffJson({ a: 1 }, { a: 2 })[0]).toMatchObject({ path: '$.a', expected: 1, actual: 2 });
    expect(diffJson({ a: 1 }, {})[0]).toMatchObject({ path: '$.a', note: 'missing' });
    expect(diffJson({}, { a: 1 })[0]).toMatchObject({ path: '$.a', note: 'unexpected' });
    expect(diffJson([1, 2], [1])[0]?.note).toMatch(/length 2 against 1/);
    expect(diffJson([1], { a: 1 })[0]?.note).toMatch(/list/);
    expect(diffJson({ a: [1, { b: 1 }] }, { a: [1, { b: 2 }] })[0]?.path).toBe('$.a[1].b');
    expect(diffJson(null, 'x')).toHaveLength(1);
  });

  it('allows a numeric tolerance and stops at the limit', () => {
    expect(diffJson({ s: 0.5 }, { s: 0.54 }, { numberTolerance: 0.05 })).toEqual([]);
    expect(diffJson({ s: 0.5 }, { s: 0.56 }, { numberTolerance: 0.05 })).toHaveLength(1);
    const many = diffJson(
      Array.from({ length: 10 }, () => 0),
      Array.from({ length: 10 }, () => 1),
      { limit: 3 },
    );
    expect(many).toHaveLength(3);
  });
});

describe('the normalizer', () => {
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const other = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

  it('numbers ids by first appearance and replaces origins, signatures, timestamps and secrets', () => {
    const n = new Normalizer({ origins: ['http://127.0.0.1:1'] });
    const out = n.value({
      url: `http://127.0.0.1:1/api/v1/images/${id}/file/?sig=.abc%3Adef&x=1`,
      again: id,
      upper: id.toUpperCase(),
      compact: id.replace(/-/g, ''),
      second: other,
      at: '2026-12-09T10:11:12.123456+00:00',
      token: 'secret-value',
      recovery_code: null,
      nested: [{ name: 'local-0123456789abcdef' }],
      count: 3,
      flag: true,
    }) as Record<string, unknown>;
    expect(out).toEqual({
      url: '<origin>/api/v1/images/<uuid:1>/file/?sig=<sig>&x=1',
      again: '<uuid:1>',
      second: '<uuid:2>',
      upper: id.toUpperCase(),
      compact: id.replace(/-/g, ''),
      at: '<ts:+00:00.6>',
      token: '<secret:12 b64url>',
      recovery_code: null,
      nested: [{ name: 'local-<id>' }],
      count: 3,
      flag: true,
    });
  });

  it('keeps the timestamp form, the fraction digits and the secret shape, so a swapped form fails', () => {
    const n = (v: string) => new Normalizer().string(v);
    expect(n('2026-12-09T10:11:12.123456Z')).toBe('<ts:Z.6>');
    expect(n('2026-12-09T10:11:12.123456+00:00')).toBe('<ts:+00:00.6>');
    // a whole second: isoformat drops a zero microsecond, so no fraction is the six-digit form
    expect(n('2026-12-09T10:11:12Z')).toBe('<ts:Z.6>');
    expect(n('2026-12-09T10:11:12+00:00')).toBe('<ts:+00:00.6>');
    expect(n('2026-12-09T10:11:12.123Z')).toBe('<ts:Z.3>');
    expect(n('2026-12-09T10:11:12')).toBe('<ts:none.6>');
    expect(n('2026-12-09T10:11:12.123456')).toBe('<ts:none.6>');
    const secret = (v: string) => (new Normalizer().value({ token: v }) as { token: string }).token;
    expect(secret('')).toBe('<secret:0 empty>');
    expect(secret('abc-DEF_123')).toBe('<secret:11 b64url>');
    expect(secret('a b')).toBe('<secret:3 other>');
    expect(secret('a+b/c=')).toBe('<secret:6 printable>');
    expect(secret('x')).not.toBe(secret('xy'));
  });

  it('applies a scenario rule', () => {
    const n = new Normalizer({ rules: [{ pattern: 'job-[0-9a-f]{8}_', replace: 'job-<short>_' }] });
    expect(n.string('job-deadbeef_outputs.zip')).toBe('job-<short>_outputs.zip');
  });
});
