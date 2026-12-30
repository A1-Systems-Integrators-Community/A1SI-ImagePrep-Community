// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bootServer,
  connectServer,
  defaultRoot,
  formatReport,
  goldenSource,
  interpolate,
  loadTrace,
  recordScenario,
  staleAccepted,
  replayTrace,
  runSteps,
  traceToSpec,
  zipNames,
  type BootedServer,
  type GoldenSource,
  type ScenarioSpec,
  type Trace,
} from '../src/index.js';

const root = defaultRoot();

function zipOf(names: string[]): Buffer {
  const entries = names.map((n) => {
    const h = Buffer.alloc(46 + n.length + 2);
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(n.length, 28);
    h.writeUInt16LE(2, 30); // extra
    h.write(n, 46, 'utf8');
    return h;
  });
  const dir = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(0, 16);
  return Buffer.concat([dir, end]);
}

describe('interpolate and zipNames', () => {
  it('fills {{vars}} whole (keeping the type) and embedded, deeply', () => {
    expect(interpolate({ a: '{{n}}', b: ['x-{{n}}'], c: 1, d: null }, { n: 7 })).toEqual({
      a: 7,
      b: ['x-7'],
      c: 1,
      d: null,
    });
    expect(() => interpolate('{{missing}}', {})).toThrow(/unknown variable/);
  });

  it('lists a ZIP in sorted order and refuses what is not one', () => {
    expect(zipNames(zipOf(['b.png', 'a.png']))).toEqual(['a.png', 'b.png']);
    expect(zipNames(Buffer.from('hello world, no zip here at all, nothing'))).toBeNull();
  });
});

describe('scenarios against a small server', () => {
  let server: http.Server;
  let base = '';
  let polls = 0;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const u = req.url ?? '';
      if (u === '/text')
        return void res
          .writeHead(200, { 'Content-Type': 'text/plain; charset=UTF-8' })
          .end(`id ${'0f8fad5b-d9cb-469f-a165-70867728950e'}`);
      if (u === '/zip')
        return void res
          .writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': 'attachment; filename="x.zip"',
          })
          .end(zipOf(['one.txt', 'two.txt']));
      if (u === '/bin')
        return void res
          .writeHead(200, { 'Content-Type': 'application/octet-stream' })
          .end(Buffer.from([1, 2, 3]));
      if (u === '/405')
        return void res.writeHead(405, { Allow: 'POST, GET', 'Content-Length': 0 }).end();
      if (u === '/allow-ok')
        return void res
          .writeHead(200, {
            Allow: 'GET',
            Location: '/x',
            'X-Frame-Options': 'DENY',
            'Content-Length': 0,
          })
          .end();
      if (u === '/none') return void res.writeHead(204).end();
      if (u === '/poll')
        return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            status: ++polls > 2 ? 'done' : 'busy',
            list: [{ k: 'b' }, { k: 'a' }],
          }),
        );
      if (u === '/never')
        return void res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end('{"status":"busy"}');
      if (u === '/json-empty')
        return void res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end('{"a":{"b":1},"drop":1}');
      if (u === '/echo') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () =>
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(
            JSON.stringify({
              type: req.headers['content-type'],
              size: Buffer.concat(chunks).length,
            }),
          ),
        );
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"detail":"Not found."}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  const ctx = () => ({ client: connectServer(base, 'L'), root, origins: [base] });
  const spec = (steps: ScenarioSpec['steps']): ScenarioSpec => ({ name: 't', steps });

  it('observes every body kind and says what it checked', async () => {
    const out = await runSteps(
      spec([
        { name: 'text', request: { path: '/text', auth: 'launch' } },
        { name: 'zip', request: { path: '/zip', auth: 'launch' } },
        { name: 'bin', request: { path: '/bin', auth: 'launch' } },
        { name: 'none', request: { path: '/none', auth: 'launch' } },
        {
          name: 'json',
          request: { path: '/json-empty', auth: 'launch' },
          ignore: ['$.drop'],
          pick: ['$.a.b'],
        },
        { name: 'full json', request: { path: '/json-empty', auth: 'launch' }, ignore: ['$.drop'] },
        { name: 'missing', request: { path: '/nowhere', auth: 'launch' } },
      ]),
      ctx(),
    );
    expect(out.map((o) => o.response.body)).toEqual([
      { kind: 'text', value: 'id <uuid:1>' },
      { kind: 'zip', names: ['one.txt', 'two.txt'] },
      { kind: 'binary', contentType: 'application/octet-stream' },
      { kind: 'none' },
      { kind: 'json', value: { '$.a.b': 1 } },
      { kind: 'json', value: { a: { b: 1 } } },
      { kind: 'json', value: { detail: 'Not found.' } },
    ]);
    expect(out[0]!.response.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(out[1]!.response.headers['content-disposition']).toBe('attachment; filename="x.zip"');
    expect(out[2]!.checked).toContain('body:binary (type only)');
    expect(out[4]!.checked).toContain('body:json(1 fields)');
  });

  it('pins Allow on a 405 only (sorted), and Location and the security headers wherever they are', async () => {
    const out = await runSteps(
      spec([
        { name: 'no', request: { path: '/405', auth: 'launch' } },
        { name: 'yes', request: { path: '/allow-ok', auth: 'launch' } },
      ]),
      ctx(),
    );
    expect(out[0]!.response.headers).toEqual({ allow: 'GET, POST' });
    expect(out[1]!.response.headers).toEqual({ location: '/x', 'x-frame-options': 'DENY' });
  });

  it('polls until the value, sorts, and fails a poll that never ends', async () => {
    const out = await runSteps(
      spec([
        {
          name: 'p',
          request: { path: '/poll', auth: 'launch' },
          poll: { path: '$.status', until: ['done'], intervalMs: 5 },
          sort: [{ path: '$.list', by: 'k' }],
        },
      ]),
      ctx(),
    );
    expect(out[0]!.response.body).toEqual({
      kind: 'json',
      value: { status: 'done', list: [{ k: 'a' }, { k: 'b' }] },
    });
    await expect(
      runSteps(
        spec([
          {
            name: 'n',
            request: { path: '/never', auth: 'launch' },
            poll: { path: '$.status', until: ['done'], intervalMs: 5, timeoutMs: 40 },
          },
        ]),
        ctx(),
      ),
    ).rejects.toThrow(/was never one of/);
  });

  it('captures into later steps, and fails on a capture that finds nothing', async () => {
    const ok = await runSteps(
      spec([
        {
          name: 'a',
          request: { path: '/json-empty', auth: 'launch' },
          capture: { v: '$.a.b', session: '$.a.b', org: '$.a.b' },
        },
        {
          name: 'b',
          request: { method: 'POST', path: '/echo', auth: 'launch', json: { v: '{{v}}' } },
        },
      ]),
      ctx(),
    );
    expect(ok[1]!.response.body).toEqual({
      kind: 'json',
      value: { type: 'application/json', size: 7 },
    });
    await expect(
      runSteps(
        spec([
          { name: 'a', request: { path: '/json-empty', auth: 'launch' }, capture: { v: '$.nope' } },
        ]),
        ctx(),
      ),
    ).rejects.toThrow(/nothing at \$\.nope/);
    await expect(
      runSteps(
        spec([{ name: 'a', request: { path: '/text', auth: 'launch' }, capture: { v: '$.x' } }]),
        ctx(),
      ),
    ).rejects.toThrow(/nothing at/);
  });

  it('sends a fixture as a raw body, and refuses a fixture outside the conformance folder', async () => {
    const out = await runSteps(
      spec([
        {
          name: 'raw',
          request: {
            method: 'POST',
            path: '/echo',
            auth: 'launch',
            bodyFixture: { fixture: 'fixtures/test-invalid.txt', type: 'text/plain' },
          },
        },
      ]),
      ctx(),
    );
    expect(out[0]!.response.body).toEqual({
      kind: 'json',
      value: { type: 'text/plain', size: 20 },
    });
    await expect(
      runSteps(
        spec([
          {
            name: 'x',
            request: {
              method: 'POST',
              path: '/echo',
              auth: 'launch',
              bodyFixture: { fixture: '../../package.json', type: 'x' },
            },
          },
        ]),
        ctx(),
      ),
    ).rejects.toThrow(/outside the conformance folder/);
  });
});

describe('the stored proof trace', () => {
  let stub: BootedServer;
  const trace = () => structuredClone(loadTrace(root, 'proof')) as Trace;
  beforeAll(async () => {
    stub = await bootServer();
  });
  afterAll(() => stub.close());

  const replay = async (t: Trace, goldens?: GoldenSource) => {
    const server = await bootServer({ start: t.start });
    try {
      return await replayTrace(
        t,
        {
          client: server.client(),
          root,
          origins: [server.baseUrl, `http://localhost:${server.port}`],
        },
        goldens,
      );
    } finally {
      await server.close();
    }
  };

  it('replays green against the stub, and every step says what it checked', async () => {
    const report = await replay(trace(), goldenSource(root));
    expect(formatReport(report)).toContain('trace proof: PASS (13 steps)');
    expect(report.steps.every((s) => s.ok && s.checked.length >= 3)).toBe(true);
    expect(report.steps.at(-1)?.checked).toContain('golden:X');
  });

  it('fails when a status, a header or a body field differs, naming the path', async () => {
    const t = trace();
    t.steps[0]!.response.status = 201;
    t.steps[1]!.response.headers['cache-control'] = 'public';
    (t.steps[5]!.response.body as { value: Record<string, unknown> }).value['$.first_name'] =
      'Someone Else';
    t.steps[3]!.response.body = { kind: 'text', value: 'x' };
    const report = await replay(t, goldenSource(root));
    expect(report.ok).toBe(false);
    const text = formatReport(report);
    expect(text).toMatch(/FAIL health with the launch token[\s\S]*status: expected 201, got 200/);
    expect(text).toMatch(/headers\.cache-control: expected "public", got "no-store"/);
    expect(text).toMatch(/\$\.first_name: expected "Someone Else", got "Oracle"/);
    expect(text).toMatch(/body\.kind: expected "text", got "json"/);
  });

  it('lets an accepted.json entry cover exactly the difference it names, and flags an entry that covers nothing', async () => {
    const t = trace();
    t.steps[0]!.response.status = 201;
    const entry = (over: object = {}) => ({
      id: 'A-1',
      trace: 'proof',
      step: 'health with the launch token',
      paths: ['status'],
      reason: 'r',
      owner: 'o',
      decision: 'first version',
      ...over,
    });
    const run = async (accepted: ReturnType<typeof entry>[]) => {
      const server = await bootServer();
      try {
        return await replayTrace(
          t,
          { client: server.client(), root, origins: [server.baseUrl] },
          goldenSource(root),
          accepted,
        );
      } finally {
        await server.close();
      }
    };
    const covered = await run([entry()]);
    expect(covered.ok).toBe(true);
    expect(covered.steps[0]!.accepted).toEqual([
      { id: 'A-1', difference: { path: 'status', expected: 201, actual: 200 } },
    ]);
    expect(formatReport(covered)).toMatch(/accepted A-1: status/);
    expect(staleAccepted([covered], [entry()])).toEqual([]);
    // Another step, another path, another trace: the difference still fails.
    expect((await run([entry({ step: 'health without a token is refused' })])).ok).toBe(false);
    expect((await run([entry({ paths: ['headers'] })])).ok).toBe(false);
    expect((await run([entry({ trace: 'gate' })])).ok).toBe(false);
    // The difference is gone: the entry is stale.
    const clean = await replay(trace(), goldenSource(root));
    expect(staleAccepted([clean], [entry()])).toEqual(['A-1']);
    expect(staleAccepted([clean], [entry({ trace: 'gate' })])).toEqual([]);
    // A difference only the packages' own replays have is never stale against the built sidecar.
    expect(staleAccepted([clean], [entry({ packageOnly: true })])).toEqual([]);
  });

  it('fails the golden when it is not the flip, and refuses a replay with no golden source', async () => {
    const source = goldenSource(root);
    // The unflipped original where the flipped golden belongs: a wrong golden must fail the step.
    const flipped: GoldenSource = {
      load: (id) => ({
        ...source.load(id),
        bytes: fs.readFileSync(path.join(root, 'fixtures', 'gradient.png')),
      }),
    };
    const report = await replay(trace(), flipped);
    expect(report.ok).toBe(false);
    const last = report.steps.at(-1)!;
    expect(last.golden?.ok).toBe(false);
    expect(formatReport(report)).toMatch(/golden flip-gradient-png \(class X\): FAILED/);
    await expect(replay(trace())).rejects.toThrow(/no golden source/);
  });

  it('derives the scenario back from the trace', () => {
    const t = trace();
    expect(traceToSpec(t).steps).toHaveLength(t.steps.length);
    expect(traceToSpec(t).steps[0]).not.toHaveProperty('response');
  });

  it('records the same trace as the stored one when run against the stub', async () => {
    const scenario = JSON.parse(
      fs.readFileSync(path.join(root, 'scenarios', 'proof.json'), 'utf8'),
    ) as ScenarioSpec;
    const { trace: recorded, goldens } = await recordScenario(scenario, {
      client: stub.client(),
      root,
      origins: [stub.baseUrl],
    });
    expect(goldens).toHaveLength(1);
    const oracle = trace();
    expect(recorded.steps.map((s) => s.response.status)).toEqual(
      oracle.steps.map((s) => s.response.status),
    );
    expect(recorded.steps[1]!.response).toEqual(oracle.steps[1]!.response);
  });
});
