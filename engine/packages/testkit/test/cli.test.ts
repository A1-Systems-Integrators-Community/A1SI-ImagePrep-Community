// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootServer, conformanceMain, defaultRoot, listTraces, loadTrace } from '../src/index.js';
import { checkCommand, main, recordCommand, replayCommand } from '../src/cli.js';

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-'));
  temps.push(d);
  return d;
};
/** A conformance folder in an engine folder of its own (what is beside it is looked through for modules). */
const tempRoot = () => {
  const root = path.join(temp(), 'conformance');
  fs.mkdirSync(root);
  return root;
};
const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
};

const real = defaultRoot();

describe('the commands', () => {
  it('check reports sizes and exits 0 for the real data', () => {
    const o = io();
    expect(checkCommand(real, o.io)).toBe(0);
    expect(o.out[0]).toMatch(/^traces \d+ bytes, goldens \d+ bytes$/);
  });

  it('check exits 1 on a problem', () => {
    const root = tempRoot();
    fs.mkdirSync(path.join(root, 'goldens'));
    fs.writeFileSync(
      path.join(root, 'goldens', 'manifest.json'),
      JSON.stringify({
        version: 1,
        goldens: [{ id: 'g', class: 'X', scenario: 's', file: 'gone.png', bytes: 1, sha256: 'x' }],
      }),
    );
    const o = io();
    expect(checkCommand(root, o.io)).toBe(1);
    expect(o.err[0]).toMatch(/DATA: golden g: gone.png is missing/);
  });

  it('replay runs the stub traces, says which it skipped, and writes a difference image on a golden failure', async () => {
    const o = io();
    const out = temp();
    expect(await replayCommand(real, { target: 'stub', outDir: out }, o.io)).toBe(0);
    const text = o.out.join('\n');
    expect(text).toMatch(/skipped \(the stub does not serve them\): .*jobs/);
    expect(text).toMatch(/conformance \(stub\): 1 traces, 13 steps, 0 traces failed/);

    // A root whose golden is not the flip: the replay fails and leaves the difference image.
    const root = tempRoot();
    fs.cpSync(real, root, { recursive: true });
    fs.copyFileSync(
      path.join(real, 'fixtures', 'gradient.png'),
      path.join(root, 'goldens', 'proof', 'flip-gradient-png.png'),
    );
    const bad = io();
    expect(await replayCommand(root, { target: 'stub', trace: 'proof', outDir: out }, bad.io)).toBe(
      1,
    );
    expect(bad.out.join('\n')).toMatch(/difference image: /);
    expect(fs.readdirSync(out)).toEqual(['flip-gradient-png-diff.png']);
  });

  it('replay fails when no trace ran, and for an unknown target', async () => {
    const root = tempRoot();
    const o = io();
    expect(await replayCommand(root, { target: 'stub', outDir: temp() }, o.io)).toBe(1);
    expect(o.err[0]).toMatch(/no trace ran/);
    const stubless = io();
    expect(await main(['replay', '--target', 'wat', '--trace', 'proof'], stubless.io, real)).toBe(
      1,
    );
    expect(stubless.err[0]).toMatch(/unknown target wat/);
  });

  it('replay needs the built sidecar for --target ts, and a token file to attach', async () => {
    const a = io();
    const lonely = path.join(temp(), 'engine', 'conformance');
    fs.mkdirSync(path.join(lonely, 'traces'), { recursive: true });
    fs.copyFileSync(
      path.join(real, 'traces', 'proof.json'),
      path.join(lonely, 'traces', 'proof.json'),
    );
    expect(await main(['replay', '--target', 'ts', '--trace', 'proof'], a.io, lonely)).toBe(1);
    expect(a.err[0]).toMatch(/sidecar-dev\.mjs: run make engine-build/);
    const b = io();
    expect(
      await main(
        ['replay', '--target', 'attach:http://127.0.0.1:1', '--trace', 'proof'],
        b.io,
        real,
      ),
    ).toBe(1);
    expect(b.err[0]).toMatch(/needs --token-file/);
  });

  it('replay can attach to a running server with a token from a file, and run a child sidecar', async () => {
    const server = await bootServer();
    const tokenFile = path.join(temp(), 'token');
    fs.writeFileSync(tokenFile, `${server.launchToken}\n`);
    const o = io();
    // The stub's first step passes, so the trace runs; steps that need the stub's own account may fail: that is the point of the exit code.
    const code = await main(
      [
        'replay',
        '--target',
        `attach:${server.baseUrl}`,
        '--token-file',
        tokenFile,
        '--trace',
        'proof',
      ],
      o.io,
      real,
    );
    expect(code).toBe(0);
    await server.close();
    const child = io();
    const fake = path.join(import.meta.dirname, 'fake-sidecar.mjs');
    expect(
      await main(['replay', '--target', `child:${fake}`, '--trace', 'proof'], child.io, real),
    ).toBe(1);
  });

  it('record writes a trace that replays green, from the scenario and a token file', async () => {
    const root = tempRoot();
    fs.cpSync(path.join(real, 'scenarios'), path.join(root, 'scenarios'), { recursive: true });
    fs.cpSync(path.join(real, 'fixtures'), path.join(root, 'fixtures'), { recursive: true });
    const server = await bootServer();
    const tokenFile = path.join(temp(), 'token');
    fs.writeFileSync(tokenFile, server.launchToken);
    const o = io();
    expect(
      await recordCommand(root, { baseUrl: server.baseUrl, tokenFile, scenario: 'proof' }, o.io),
    ).toBe(0);
    expect(o.out).toEqual(['recorded proof: 13 steps, 1 goldens']);
    await server.close();
    expect(listTraces(root)).toEqual(['proof']);
    expect(loadTrace(root, 'proof').steps).toHaveLength(13);
    const again = io();
    expect(await replayCommand(root, { target: 'stub', outDir: temp() }, again.io)).toBe(0);
    // With no scenarios there is nothing to record.
    expect(
      await recordCommand(tempRoot(), { baseUrl: 'http://127.0.0.1:1', tokenFile }, io().io),
    ).toBe(1);
  });
});

describe('main', () => {
  it('dispatches, refuses a missing argument and prints usage', async () => {
    const a = io();
    expect(await main(['check'], a.io, real)).toBe(0);
    const b = io();
    expect(await main(['record'], b.io, real)).toBe(1);
    expect(b.err[0]).toMatch(/needs --base-url and --token-file/);
    const c = io();
    expect(await main([], c.io, real)).toBe(64);
    expect(c.err[0]).toMatch(/usage: conformance/);
    expect(await main(['replay', '--trace', 'nope'], io().io, real)).toBe(1);
    expect(conformanceMain).toBe(main);
  });

  it('runs against the console when no io is given', async () => {
    const spy: string[] = [];
    const original = console.log;
    console.log = (l: string) => void spy.push(l);
    try {
      expect(await main(['check'], undefined, real)).toBe(0);
    } finally {
      console.log = original;
    }
    expect(spy[0]).toMatch(/^traces/);
  });
});

describe('report (make engine-conformance)', () => {
  it('prints the four criteria for the real data against the stub: pending, not failed', async () => {
    const o = io();
    const code = await main(['report', '--target', 'stub', '--no-suites'], o.io, real);
    const text = o.out.join('\n');
    expect(code).toBe(0);
    for (const n of [1, 2, 3, 4]) expect(text).toContain(`Criterion ${n}:`);
    expect(text).toMatch(/pipeline steps with a golden: \d+ of \d+/);
    expect(text).toContain('golden suites and accepted-difference tests: not run');
    expect(text).toMatch(/Summary: \d+ met, \d+ pending, 0 failed of 4 criteria/);
  });

  it('exits 1 with --strict while anything is pending, and prints JSON with --json', async () => {
    const strict = io();
    expect(
      await main(['report', '--target', 'stub', '--no-suites', '--strict'], strict.io, real),
    ).toBe(1);
    const j = io();
    await main(['report', '--target', 'stub', '--no-suites', '--json'], j.io, real);
    const parsed = JSON.parse(j.out.join('\n')) as { target: string; criteria: { id: number }[] };
    expect(parsed.target).toBe('stub');
    expect(parsed.criteria.map((c) => c.id)).toEqual([1, 2, 3, 4]);
  });
});
