// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The contract fuzz's own checks: it must catch what it claims to catch, against a server that does it.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApiClient,
  emptyTally,
  fuzzOperation,
  materializeDisk,
  operationsOf,
  Rng,
  storedZip,
  violationOf,
  zipNames,
  type Operation,
  type Pool,
} from '../src/index.js';

const json = (status: number, body: unknown) => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: Buffer.from(JSON.stringify(body)),
});

describe('violationOf', () => {
  it.each([
    ['{detail}', json(404, { detail: 'Not found.' })],
    ['{detail, code, extra}', json(409, { detail: 'no', code: 'x', index: 2 })],
    ['the gate’s {code}', json(403, { code: 'launch_refused' })],
    ['field errors', json(400, { name: ['required'], paths: { '0': ['too long'] } })],
    ['a list of messages', json(400, ['no'])],
    ['a success', json(200, { anything: 1 })],
  ])('accepts %s', (_what, res) => {
    expect(violationOf('GET', res)).toBeNull();
  });

  it.each([
    ['a 500', json(500, { detail: 'x' }), 'server error 500'],
    ['a dropped connection', { status: 0, headers: {}, body: Buffer.alloc(0) }, 'dropped'],
    [
      'HTML',
      { status: 404, headers: { 'content-type': 'text/html' }, body: Buffer.from('<p>') },
      'not JSON',
    ],
    ['an empty body', { status: 400, headers: {}, body: Buffer.alloc(0) }, 'not JSON'],
    ['another shape', json(400, { statusCode: 400, error: 'Bad' }), 'neither'],
    ['an empty object', json(400, {}), 'neither'],
    ['a bare string', json(400, 'no'), 'not an object'],
  ])('refuses %s', (_what, res, why) => {
    expect(violationOf('GET', res)).toContain(why);
  });
});

describe('operationsOf the frozen OpenAPI', () => {
  const spec = JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, '../../contract/openapi.json'), 'utf8'),
  ) as unknown;
  const operations = operationsOf(spec);

  it('covers all 80 operations and the engine’s restore route', () => {
    expect(operations).toHaveLength(81);
    expect(new Set(operations.map((o) => `${o.method} ${o.path}`)).size).toBe(81);
  });

  it('knows the fields of typed and untyped bodies', () => {
    const body = (key: string) =>
      Object.keys(operations.find((o) => `${o.method} ${o.path}` === key)!.body);
    expect(body('POST /api/v1/jobs/')).toContain('image_ids');
    expect(body('POST /api/v1/local/setup/')).toContain('password_protected');
  });
});

describe('fuzzOperation against a server', () => {
  let server: http.Server;
  let client: ApiClient;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const bad = req.url!.startsWith('/crash/') ? 500 : req.url!.startsWith('/html/') ? 404 : 400;
      res.writeHead(bad, { 'content-type': bad === 404 ? 'text/html' : 'application/json' });
      res.end(bad === 404 ? '<h1>no</h1>' : JSON.stringify({ detail: 'no' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    client = new ApiClient({ baseUrl: `http://127.0.0.1:${port}`, launchToken: 'L'.repeat(43) });
    client.session = 's';
    client.org = '1';
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const pool: Pool = {
    ids: {},
    paths: ['relative'],
  };
  const run = async (url: string) => {
    const op: Operation = {
      method: 'POST',
      path: url,
      query: [],
      body: { name: { type: 'string' } },
    };
    const tally = emptyTally();
    await fuzzOperation(new Rng(7), pool, op, { client, runs: 20 }, tally);
    return tally;
  };

  it('finds nothing in a server that keeps the envelope, and counts what it sent', async () => {
    const tally = await run('/fine/');
    expect(tally.requests).toBe(20);
    expect(tally.sent['POST /fine/']).toBe(20);
    expect(tally.violations).toEqual([]);
    expect([...tally.reached]).toEqual(['POST /fine/']);
  });

  it.each([
    ['/crash/', 'server error 500'],
    ['/html/', '404 is not JSON (text/html)'],
  ])('reports every bad answer of %s with the request that made it', async (url, why) => {
    const tally = await run(url);
    expect(tally.violations).toHaveLength(20);
    expect(tally.violations[0]!.why).toBe(why);
    expect(tally.violations[0]!.request).toContain(`POST ${url}`);
  });

  it('puts what is known of a resource in the path: by the list’s name, or by what the id is said to be of', async () => {
    const sent = async (url: string, ids: Pool['ids']) => {
      const op: Operation = { method: 'GET', path: url, query: [], body: {} };
      const tally = emptyTally();
      const known = { ...pool, ids, names: { note_id: 'notes' } };
      await fuzzOperation(new Rng(7), known, op, { client, runs: 40 }, tally);
      return tally.violations.map((v) => v.request).join('\n');
    };
    const requests = await sent('/crash/v1/boards/{id}/notes/{note_id}/x/{batch_id}/', {
      boards: ['board-1'],
      notes: ['note-1'],
      batches: ['batch-1'],
    });
    expect(requests).toMatch(/\/boards\/board-1\/notes\/note-1\/x\/batch-1\//);
    // some requests still name something that is not there
    expect(requests).toMatch(/\/boards\/(?!board-1\/)[^/]+\/notes/);
  });

  it('gives the same requests for the same seed', async () => {
    const a = await run('/crash/');
    const b = await run('/crash/');
    expect(a.violations.map((v) => v.request)).toEqual(b.violations.map((v) => v.request));
  });
});

describe('the files of a scenario', () => {
  it('writes a stored ZIP the reader lists, the same bytes each time', () => {
    const members = [
      { name: 'manifest.json', data: Buffer.from('{}') },
      { name: 'files/images/a', data: Buffer.from('abc') },
    ];
    expect(zipNames(storedZip(members))).toEqual(['files/images/a', 'manifest.json']);
    expect(storedZip(members)).toEqual(storedZip(members));
  });

  it('makes the files, refuses one outside its folder, and removes them all', () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'disk-test-'));
    try {
      const disk = materializeDisk(
        [
          { path: 'a.txt', text: 'x' },
          { path: 'big', bytes: 1000 },
          { path: 'in/data', inData: true, text: 'y' },
        ],
        () => Buffer.alloc(0),
        data,
      );
      expect(fs.statSync(path.join(disk.dir, 'big')).size).toBe(1000);
      expect(fs.readFileSync(path.join(data, 'in/data'), 'utf8')).toBe('y');
      disk.cleanup();
      expect(fs.existsSync(disk.dir)).toBe(false);
      expect(fs.existsSync(path.join(data, 'in/data'))).toBe(false);
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
    expect(() => materializeDisk([{ path: '../x', text: '' }], () => Buffer.alloc(0), '')).toThrow(
      'outside its folder',
    );
  });
});
