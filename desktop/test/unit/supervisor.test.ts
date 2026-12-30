// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The supervisor against the stub sidecar: real processes, a real pipe, a real socket. */
import { rmSync } from 'node:fs';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeSidecar, sidecarEnv, type SidecarCommand } from '../../src/sidecar/command';
import { engineRequest } from '../../src/sidecar/request';
import {
  Supervisor,
  type SidecarState,
  type SupervisorOptions,
} from '../../src/sidecar/supervisor';
import { limit } from '../../../engine/test/machine.mjs';

const stub = path.resolve(__dirname, '../stub-sidecar/stub-sidecar.mjs');
const running: Supervisor[] = [];

/** A GET as the shell's own; the status, or null when the connection ended without an answer. */
const ask = (sidecar: Supervisor, url: string) =>
  new Promise<{ status: number; body: string } | null>((resolve) => {
    const asked = engineRequest(sidecar.session!, { method: 'GET', path: url });
    asked.on('error', () => resolve(null));
    asked.on('response', (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => (body += chunk.toString()));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
    });
    asked.end();
  });

function supervise(mode: string, over: Partial<SupervisorOptions> = {}) {
  const states: SidecarState[] = [];
  const logs: string[] = [];
  const sidecar = new Supervisor({
    command: nodeSidecar(process.execPath, stub, [mode]),
    allowedOrigin: 'app://imageprep',
    installDir: '/app/shared',
    onState: (state) => states.push(state),
    log: (line) => logs.push(line),
    restartDelayMs: 20,
    ...over,
  });
  running.push(sidecar);
  return { sidecar, states, logs };
}

async function until(check: () => boolean, timeoutMs = limit(10000)): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterEach(async () => {
  await Promise.all(running.splice(0).map((s) => s.stop()));
});

describe('supervisor', () => {
  it('hands over the tokens and gets a socket that accepts the launch token', async () => {
    const { sidecar, states } = supervise('ok');
    sidecar.start();
    await until(() => sidecar.session !== null);
    const session = sidecar.session!;
    expect(session.mainToken).not.toBe(session.launchToken);
    expect(states.at(-1)).toEqual({ status: 'ready', busy: false });
    expect(await ask(sidecar, '/')).toEqual({ status: 200, body: '{"token_matches":true}' });
  });

  it('keeps the tokens out of argv and the environment, and passes no NODE_ variable', async () => {
    process.env.NODE_PATH = '/nowhere';
    const { sidecar, logs } = supervise('report');
    sidecar.start();
    await until(() => logs.some((l) => l.startsWith('report ')));
    delete process.env.NODE_PATH;
    const report = JSON.parse(logs.find((l) => l.startsWith('report '))!.slice(7));
    expect(report).toMatchObject({
      keys: ['allowed_origin', 'install_dir', 'launch_token', 'main_token'],
      allowed_origin: 'app://imageprep',
      install_dir: '/app/shared',
      token_lengths: [43, 43],
      in_argv: false,
      in_env: false,
      exec_argv: ['--disable-sigusr1'],
      // not the folder the app was started from, which on Windows is that of a file opened by a double click
      cwd: fs.realpathSync(path.dirname(process.execPath)),
    });
    // None at all, except on Windows, where it is the system folders the supervisor sets.
    expect(report.path).toBe(sidecarEnv(process.env).PATH ?? null);
    expect(report.env).not.toContain('NODE_PATH');
  });

  it('removes the tokens from anything the sidecar prints', async () => {
    const { sidecar, logs } = supervise('leak');
    sidecar.start();
    await until(() => sidecar.session !== null && logs.length > 0);
    expect(logs).toContain('debug [redacted] [redacted]');
    expect(logs.join()).not.toContain(sidecar.session!.launchToken);
  });

  it('forgets the session when the engine dies, and another takes its place with the same tokens', async () => {
    const seen: string[] = [];
    const states: SidecarState[] = [];
    let cleared = true;
    const { sidecar } = supervise('ok', {
      onState: (state) => {
        states.push(state);
        if (state.status === 'ready') seen.push(sidecar.session!.launchToken);
        // Every state but `ready` has no session: nobody asks an engine that is gone.
        else if (sidecar.session !== null) cleared = false;
      },
    });
    sidecar.start();
    const first = await sidecar.ready();
    expect(await ask(sidecar, '/api/__crash')).toBeNull();
    await until(() => seen.length === 2);
    expect(cleared).toBe(true);
    // The page's signed links and its session outlive an engine
    expect(seen[1]).toBe(seen[0]);
    expect((await sidecar.ready())!.socketPath).not.toBe(first!.socketPath);
    expect(states.filter((s) => s.status === 'starting').map((s) => s.again)).toEqual([
      false,
      true, // told that one is coming
      true, // and that it started
    ]);
  });

  it('says that it takes the place of another only when it does: not first, nor after a restore', async () => {
    const { sidecar, logs } = supervise('report');
    const told = () =>
      logs
        .filter((l) => l.startsWith('report '))
        .map((l) => (JSON.parse(l.slice(7)) as { keys: string[] }).keys.includes('resumed'));
    sidecar.start();
    await sidecar.ready();
    await ask(sidecar, '/api/__crash');
    await until(() => told().length === 2 && sidecar.session !== null);
    await sidecar.replace();
    await sidecar.ready();
    await until(() => told().length === 3);
    expect(told()).toEqual([false, true, false]);
  });

  it('has other tokens for another library, and starts none once it was told to stop meanwhile', async () => {
    const { sidecar, states } = supervise('ok');
    sidecar.start();
    const { launchToken, mainToken } = (await sidecar.ready())!;
    await sidecar.replace();
    const next = (await sidecar.ready())!;
    expect(next.launchToken).not.toBe(launchToken);
    expect(next.mainToken).not.toBe(mainToken);
    const seen = states.length;
    await Promise.all([sidecar.replace(), sidecar.stop()]);
    expect(states.slice(seen)).toEqual([{ status: 'stopped' }]);
    expect(sidecar.pid).toBeUndefined();
  });

  it('knows an engine that is being replaced from none at all', async () => {
    const { sidecar } = supervise('ok', { restartDelayMs: 200 });
    expect(sidecar.replacing).toBe(false);
    sidecar.start();
    expect(sidecar.replacing).toBe(false); // the first is no replacement
    await sidecar.ready();
    expect(sidecar.replacing).toBe(false);
    await ask(sidecar, '/api/__crash');
    await until(() => sidecar.session === null);
    expect(sidecar.replacing).toBe(true);
    await sidecar.ready();
    expect(sidecar.replacing).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'replaces one whose address was cleared away at once: it answers nobody any more',
    async () => {
      const { sidecar, logs } = supervise('ok', { watchMs: 40, goneAfter: 1000 });
      sidecar.start();
      const { socketPath } = (await sidecar.ready())!;
      rmSync(path.dirname(socketPath), { recursive: true });
      await until(() => sidecar.session !== null && sidecar.session.socketPath !== socketPath);
      expect(logs).toContain('its address is gone');
    },
  );

  it('lets whoever needs an engine wait for it, over a restart too, and lets go at the end', async () => {
    const { sidecar } = supervise('ok');
    const early = sidecar.ready();
    sidecar.start();
    expect(await early).toBe(sidecar.session);
    await ask(sidecar, '/api/__crash');
    await until(() => sidecar.session === null);
    expect(await sidecar.ready()).not.toBeNull();
    const { sidecar: never } = supervise('silent');
    never.start();
    const waiting = never.ready();
    await never.stop();
    expect(await waiting).toBeNull();
    expect(await never.ready()).toBeNull();
  });

  it('is not ready before the engine has answered: one that listens and says nothing is replaced', async () => {
    const { sidecar, states } = supervise('no-answer', { answerMs: 200, maxRestarts: 0 });
    sidecar.start();
    await until(() => states.at(-1)?.status === 'failed');
    expect(states.at(-1)).toMatchObject({ reason: 'it does not answer' });
    expect(states.some((s) => s.status === 'ready')).toBe(false);
  });

  it('says that a frozen engine is busy, then replaces it', async () => {
    const { sidecar, states } = supervise('ok', { watchMs: 60, busyAfter: 2, goneAfter: 4 });
    sidecar.start();
    const pid = (await sidecar.ready()) && sidecar.pid!;
    await ask(sidecar, '/api/__freeze');
    await until(() => states.some((s) => s.status === 'ready' && s.busy));
    await until(() => states.filter((s) => s.status === 'ready' && !s.busy).length === 2);
    expect(alive(pid!)).toBe(false);
    expect(sidecar.pid).not.toBe(pid);
  });

  it('gives the checks of a large library the time they take', async () => {
    const { sidecar, states } = supervise('slow-check', { silenceMs: 400, maxRestarts: 0 });
    sidecar.start();
    expect(await sidecar.ready()).not.toBeNull();
    expect(states.map((s) => (s.status === 'starting' ? s.step : s.status))).toEqual([
      'opening',
      'checking',
      'ready',
    ]);
  });

  it.each([
    ['exit-before-ready', 'sidecar ended (3)', 3],
    ['bad-ready', 'unusable READY line from the sidecar', null],
  ])('gives up on %s after its restarts', async (mode, reason, exitCode) => {
    const { sidecar, states } = supervise(mode, { maxRestarts: 1 });
    sidecar.start();
    await until(() => states.at(-1)?.status === 'failed');
    expect(states.at(-1)).toEqual({ status: 'failed', reason, exitCode });
    expect(sidecar.session).toBeNull();
  });

  it('does not restart a sidecar the database stopped', async () => {
    const { sidecar, states } = supervise('database-damaged', { maxRestarts: 3 });
    sidecar.start();
    await until(() => states.some((s) => s.status === 'failed'));
    expect(states.filter((s) => s.status === 'starting')).toHaveLength(1);
    expect(states.at(-1)).toMatchObject({ status: 'failed', exitCode: 6 });
  });

  it('kills a sidecar that never says a word', async () => {
    const { sidecar, states } = supervise('silent', { silenceMs: 300, maxRestarts: 0 });
    sidecar.start();
    const pid = sidecar.pid!;
    await until(() => states.at(-1)?.status === 'failed');
    expect(states.at(-1)).toMatchObject({ reason: 'nothing heard for 300 ms' });
    expect(alive(pid)).toBe(false);
  });

  it('reports an interpreter that is not there', async () => {
    const command: SidecarCommand = { executable: path.resolve('/no/such/node'), args: [] };
    const { sidecar, states } = supervise('ok', { command, maxRestarts: 0 });
    sidecar.start();
    await until(() => states.at(-1)?.status === 'failed');
    expect(states.at(-1)).toMatchObject({ reason: expect.stringContaining('did not start') });
  });

  it('stops by ending stdin, and starts again only when asked', async () => {
    const { sidecar, states } = supervise('ok');
    sidecar.start();
    sidecar.start();
    await until(() => sidecar.session !== null);
    const pid = sidecar.pid!;
    await sidecar.stop();
    expect(sidecar.session).toBeNull();
    expect(alive(pid)).toBe(false);
    expect(states.filter((s) => s.status === 'ready')).toHaveLength(1);
    expect(states.at(-1)).toEqual({ status: 'stopped' });
  });

  it('kills a sidecar that ignores the end of stdin', async () => {
    const { sidecar } = supervise('ignore-eof', { stopTimeoutMs: 200 });
    sidecar.start();
    await until(() => sidecar.session !== null);
    const pid = sidecar.pid!;
    await sidecar.stop();
    expect(alive(pid)).toBe(false);
  });

  it('starts the count again after a sidecar that stayed ready', async () => {
    const states: SidecarState[] = [];
    const { sidecar } = supervise('crash-after-ready', {
      maxRestarts: 1,
      stableAfterMs: 50,
      onState: (state) => states.push(state),
    });
    sidecar.start();
    await until(() => states.filter((s) => s.status === 'ready').length === 4);
    expect(states.some((s) => s.status === 'failed')).toBe(false);
  });

  it('gives up on a sidecar that keeps hanging, however long each attempt takes', async () => {
    // Three attempts take longer than the stable time, as 30 s attempts do against 60 s.
    const { sidecar, states } = supervise('silent', {
      silenceMs: 300,
      stableAfterMs: 400,
      maxRestarts: 2,
    });
    sidecar.start();
    await until(() => states.at(-1)?.status === 'failed', limit(5000));
    expect(states.at(-1)).toMatchObject({ reason: 'nothing heard for 300 ms' });
  });

  it('cancels a pending restart when stopped', async () => {
    const { sidecar, states } = supervise('exit-before-ready', { restartDelayMs: 500 });
    sidecar.start();
    await until(() => states.length > 1 && sidecar.pid === undefined);
    await sidecar.stop();
    const seen = states.length;
    // Past the delay: a restart that was not cancelled would have started a process by now.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(states).toHaveLength(seen);
    expect(sidecar.pid).toBeUndefined();
    expect(states.at(-1)).toEqual({ status: 'stopped' });
  });
});
