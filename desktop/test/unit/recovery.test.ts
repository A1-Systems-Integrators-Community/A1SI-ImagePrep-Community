// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The crash dialog's loop, and the sidecar's restore mode as the shell runs it (a real process and pipe). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recover, type RecoveryDeps } from '../../src/recovery';
import { nodeSidecar } from '../../src/sidecar/command';
import { runOfflineRestore } from '../../src/sidecar/offline-restore';

const folders: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-'));
  folders.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of folders.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const NAME = 'imageprep-20260101-000000.sqlite3';

function deps(over: {
  choices: ('retry' | 'restore' | 'quit')[];
  picks?: (string | null)[];
  confirms?: boolean[];
  codes?: (number | null)[];
}) {
  const backupsDir = tempDir();
  const messages: [string, boolean][] = [];
  const choices = [...over.choices];
  const picks = [...(over.picks ?? [])];
  const confirms = [...(over.confirms ?? [])];
  const codes = [...(over.codes ?? [])];
  const run = {
    dialogs: {
      engineFailed: vi.fn(async (message: string, canRestore: boolean) => {
        messages.push([message, canRestore]);
        return choices.shift() ?? ('quit' as const);
      }),
      pickBackup: vi.fn(async (folder: string) => {
        const pick = picks.shift() ?? null;
        return pick === NAME ? path.join(folder, NAME) : pick;
      }),
      confirmRestore: vi.fn(async () => confirms.shift() ?? false),
    },
    backupsDir,
    restore: vi.fn(async () => (codes.length ? codes.shift()! : 0)),
    retry: vi.fn(),
    quit: vi.fn(),
  } satisfies RecoveryDeps;
  return { run, messages };
}

describe('recover', () => {
  it('tries again or quits, and offers no restore for another kind of failure', async () => {
    for (const code of [null, 1, 3, 4, 5, 8]) {
      const { run, messages } = deps({ choices: ['restore'] });
      await recover(code, run);
      expect(messages).toHaveLength(1);
      expect(messages[0]![1]).toBe(false);
      // a dialog that answered `restore` anyway opens no file dialog
      expect(run.dialogs.pickBackup).not.toHaveBeenCalled();
      expect(run.quit).toHaveBeenCalledOnce();
    }
    const again = deps({ choices: ['retry'] });
    await recover(8, again.run);
    expect(again.run.retry).toHaveBeenCalledOnce();
  });

  it('restores the chosen backup by name, then starts the engine', async () => {
    for (const code of [6, 7, 10]) {
      const { run, messages } = deps({ choices: ['restore'], picks: [NAME], confirms: [true] });
      await recover(code, run);
      expect(messages[0]![1]).toBe(true);
      expect(run.restore).toHaveBeenCalledExactlyOnceWith(NAME);
      expect(run.retry).toHaveBeenCalledOnce();
      expect(run.quit).not.toHaveBeenCalled();
    }
  });

  it('goes back to the dialog on a cancel, a file from elsewhere or a failed restore', async () => {
    const elsewhere = path.join(tempDir(), NAME);
    const { run, messages } = deps({
      choices: [
        'restore',
        'restore',
        'restore',
        'restore',
        'restore',
        'restore',
        'restore',
        'quit',
      ],
      picks: [null, elsewhere, path.join(elsewhere, 'gone', NAME), NAME, NAME, NAME, NAME],
      confirms: [false, true, true, true],
      codes: [9, 7, 1],
    });
    await recover(6, run);
    expect(run.restore).toHaveBeenCalledTimes(3);
    expect(run.retry).not.toHaveBeenCalled();
    expect(run.quit).toHaveBeenCalledOnce();
    const first = messages.map(([message]) => message.split('\n')[0]);
    expect(first[2]).toContain('not one of this library');
    expect(first[3]).toContain('not one of this library');
    expect(first[4]).toContain('damaged'); // the cancelled confirmation says nothing new
    expect(first[5]).toContain('not a sound backup');
    expect(first[6]).toContain('newer version');
    expect(first[7]).toContain('was not replaced');
  });
});

describe('runOfflineRestore', () => {
  /** A stand-in sidecar: records what it was given and ends with the code its data folder names. */
  function fake(body: string) {
    const dir = tempDir();
    const script = path.join(dir, 'fake.mjs');
    fs.writeFileSync(script, body);
    return { dir, command: nodeSidecar(process.execPath, script, ['--data-dir', dir]) };
  }

  it('passes the file name on stdin, `--restore` last, and answers the exit code', async () => {
    const { dir, command } = fake(`
      import fs from 'node:fs';
      let line = '';
      process.stdin.on('data', (c) => (line += c));
      process.stdin.on('end', () => {
        const dir = process.argv[3];
        fs.writeFileSync(dir + '/got', JSON.stringify({ argv: process.argv.slice(2), line, env: Object.keys(process.env), cwd: process.cwd() }));
        process.stderr.write('sidecar: said\\n');
        process.exit(9);
      });
    `);
    const log: string[] = [];
    expect(await runOfflineRestore(command, NAME, (l) => log.push(l))).toBe(9);
    const got = JSON.parse(fs.readFileSync(path.join(dir, 'got'), 'utf8'));
    expect(got.argv).toEqual(['--data-dir', dir, '--restore']);
    expect(got.line).toBe(`{"backup":"${NAME}"}\n`);
    // On Windows one that the shell sets itself (`sidecarEnv`), always to the same value
    expect(got.env.filter((name: string) => name.startsWith('NODE_'))).toEqual(
      process.platform === 'win32' ? ['NODE_PENDING_PIPE_INSTANCES'] : [],
    );
    expect(got.cwd).toBe(fs.realpathSync(path.dirname(process.execPath)));
    expect(log).toEqual(['sidecar: said']);
  });

  it('ends a child that hangs, and reports one that does not start', async () => {
    const { command } = fake('setInterval(() => {}, 1000);');
    expect(await runOfflineRestore(command, NAME, () => {}, 200)).toBeNull();
    const log: string[] = [];
    const missing = { executable: path.join(tempDir(), 'no-node'), args: [] };
    expect(await runOfflineRestore(missing, NAME, (l) => log.push(l))).toBeNull();
    expect(log.join()).toContain('did not start');
  });
});
