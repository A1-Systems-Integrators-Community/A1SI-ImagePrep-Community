// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The engine's side of the shell: its command, the profile secrets, and the handshake line with `secrets`. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { engineAnswers } from '../../src/sidecar/request';
import { nodeSidecar } from '../../src/sidecar/command';
import { handshakeLine, newToken } from '../../src/sidecar/protocol';
import {
  loadProfileSecrets,
  SECRETS_FILE,
  SecretsRefused,
  writeAtomically,
  type SafeStorageLike,
} from '../../src/sidecar/secrets';
import { Supervisor, type SupervisorOptions } from '../../src/sidecar/supervisor';
import { limit } from '../../../engine/test/machine.mjs';

const stub = path.resolve(__dirname, '../stub-sidecar/stub-sidecar.mjs');
const running: Supervisor[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((s) => s.stop()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'imageprep-secrets-'));
  dirs.push(dir);
  return dir;
};

/**
 * Reversible stand-in for safeStorage: not encryption, only a different byte string, marked as Chromium marks it (`v10` is
 * the keychain's key on macOS and Windows, and the password everyone has on Linux).
 */
function fakeStorage(over: Partial<SafeStorageLike> = {}, mark = 'v10'): SafeStorageLike {
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (plain) =>
      Buffer.concat([Buffer.from(mark), Buffer.from(plain, 'utf8').reverse()]),
    decryptStringAsync: async (buffer) => ({
      result: Buffer.from(buffer.subarray(3)).reverse().toString('utf8'),
      shouldReEncrypt: false,
    }),
    ...over,
  };
}
/** This suite runs on Linux too, where the mark of a keyring is another. */
const load = (dir: string, storage: SafeStorageLike = fakeStorage()) =>
  loadProfileSecrets(dir, storage, 'darwin');

async function until(check: () => boolean, timeoutMs = limit(10000)): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function supervise(mode: string, secrets: Record<string, string> | undefined, over = {}) {
  const logs: string[] = [];
  const options: SupervisorOptions = {
    command: nodeSidecar(process.execPath, stub, [mode]),
    allowedOrigin: 'app://imageprep',
    installDir: '/app/shared',
    secrets,
    log: (line) => logs.push(line),
    restartDelayMs: 20,
    ...over,
  };
  const sidecar = new Supervisor(options);
  running.push(sidecar);
  return { sidecar, logs };
}

describe('the Node sidecar command', () => {
  it('is the Node binary on the bundle, with absolute paths only', () => {
    expect(nodeSidecar('/n/node', '/e/sidecar.mjs', ['--data-dir', '/d'])).toEqual({
      executable: '/n/node',
      args: ['--disable-sigusr1', '/e/sidecar.mjs', '--data-dir', '/d'],
    });
    expect(() => nodeSidecar('node', '/e/sidecar.mjs')).toThrow('absolute');
    expect(() => nodeSidecar('/n/node', 'sidecar.mjs')).toThrow('absolute');
  });
});

describe('profile secrets', () => {
  it('are made once, stored encrypted and owner-only, and read back unchanged', async () => {
    const dir = path.join(tempDir(), 'profile');
    const first = await load(dir);
    expect(Object.keys(first)).toEqual(['SECRET_KEY']);
    expect(first.SECRET_KEY).toHaveLength(64);
    const file = path.join(dir, SECRETS_FILE);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o077).toBe(0);
      expect(statSync(dir).mode & 0o077).toBe(0);
    }
    expect(readFileSync(file, 'latin1')).not.toContain(first.SECRET_KEY);
    expect(await load(dir)).toEqual(first);
  });

  it('are refused on Linux without a keyring, though Electron says that it can encrypt', async () => {
    const dir = path.join(tempDir(), 'profile');
    const everyones = fakeStorage({}, 'v10');
    await expect(loadProfileSecrets(dir, everyones, 'linux')).rejects.toThrow(/no keyring/);
    expect(existsSync(path.join(dir, SECRETS_FILE))).toBe(false);
    // and one written so, by whatever, is not read
    writeFileSync(path.join(dir, SECRETS_FILE), await everyones.encryptStringAsync('{}'));
    await expect(loadProfileSecrets(dir, everyones, 'linux')).rejects.toThrow(SecretsRefused);
  });

  it.each(['v11', 'v12'])('are kept on Linux under the keyring’s key (%s)', async (mark) => {
    const dir = path.join(tempDir(), 'profile');
    const keyring = fakeStorage({}, mark);
    const first = await loadProfileSecrets(dir, keyring, 'linux');
    expect(await loadProfileSecrets(dir, keyring, 'linux')).toEqual(first);
  });

  it('are refused when nothing was encrypted, or encryption is not available', async () => {
    const plain = fakeStorage({ encryptStringAsync: async (text) => Buffer.from(text) });
    await expect(load(tempDir(), plain)).rejects.toThrow(SecretsRefused);
    const none = fakeStorage({ isAsyncEncryptionAvailable: async () => false });
    await expect(load(tempDir(), none)).rejects.toThrow('not available');
  });

  it('say that a keychain is locked, not that the secrets are lost', async () => {
    const dir = tempDir();
    await load(dir);
    const fails = (message: string, over: Partial<SafeStorageLike> = {}) =>
      fakeStorage({ decryptStringAsync: () => Promise.reject(new Error(message)), ...over });
    const later = fails('safeStorage.x is temporarily unavailable. Please try again.');
    await expect(load(dir, later)).rejects.toThrow(/keychain is locked/);
    // Linux: a locked keyring gives no key, so what is encrypted now is under the password everyone has
    const linux = tempDir();
    const ring = fakeStorage({}, 'v11');
    await loadProfileSecrets(linux, ring, 'linux');
    const lockedRing = {
      ...ring,
      ...fails('no key'),
      encryptStringAsync: fakeStorage().encryptStringAsync,
    };
    await expect(loadProfileSecrets(linux, lockedRing, 'linux')).rejects.toThrow(/is locked/);
    const lost = { ...lockedRing, encryptStringAsync: ring.encryptStringAsync };
    await expect(loadProfileSecrets(linux, lost, 'linux')).rejects.toThrow('cannot be decrypted');
  });

  it('are written again when the system has a newer key, and read all the same when that fails', async () => {
    const dir = tempDir();
    const first = await load(dir);
    const file = path.join(dir, SECRETS_FILE);
    const before = readFileSync(file);
    const rotated = (encryptStringAsync: SafeStorageLike['encryptStringAsync']) =>
      fakeStorage({
        encryptStringAsync,
        decryptStringAsync: async (buffer) => ({
          ...(await fakeStorage().decryptStringAsync(buffer)),
          shouldReEncrypt: true,
        }),
      });
    const failing = rotated(async () => Promise.reject(new Error('no')));
    expect(await load(dir, failing)).toEqual(first);
    expect(readFileSync(file).equals(before)).toBe(true);
    const spaced = rotated((text) => fakeStorage().encryptStringAsync(`${text} `));
    expect(await load(dir, spaced)).toEqual(first);
    expect(readFileSync(file).equals(before)).toBe(false);
    expect(await load(dir)).toEqual(first);
  });

  it('stop the start when an existing file cannot be read, and are never made anew', async () => {
    const dir = tempDir();
    const original = await load(dir);
    const locked = fakeStorage({
      decryptStringAsync: async () => {
        throw new Error('no');
      },
    });
    await expect(load(dir, locked)).rejects.toThrow('cannot be decrypted');
    const file = path.join(dir, SECRETS_FILE);
    for (const damaged of ['{"SOMETHING_ELSE":"a"}', '{"SECRET_KEY":""}', 'not JSON']) {
      writeFileSync(file, await fakeStorage().encryptStringAsync(damaged));
      await expect(load(dir)).rejects.toThrow('cannot be decrypted');
    }
    writeFileSync(file, 'not encrypted at all');
    await expect(load(dir)).rejects.toThrow('cannot be decrypted');
    // a folder where the file should be: not "missing"
    const odd = tempDir();
    writeFileSync(path.join(odd, 'x'), '');
    await expect(load(path.join(odd, 'x'))).rejects.toThrow(SecretsRefused);
    expect(original.SECRET_KEY).toBeTruthy();
  });
});

describe('a profile whose secrets file is gone', () => {
  it('is refused: new secrets are made only for a brand-new profile', async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, 'imageprep.sqlite'), 'data');
    await expect(load(dir)).rejects.toThrow(/holds a profile/);
    expect(readdirSync(dir)).toEqual(['imageprep.sqlite']);
  });

  it('is also refused with any other profile file, but not for a lock or a temp file alone', async () => {
    const other = tempDir();
    mkdirSync(path.join(other, 'library'));
    await expect(load(other)).rejects.toThrow(SecretsRefused);
    const fresh = tempDir();
    writeFileSync(path.join(fresh, 'library.lock'), '');
    writeFileSync(path.join(fresh, `${SECRETS_FILE}.1.tmp`), 'x');
    expect(Object.keys(await load(fresh))).toEqual(['SECRET_KEY']);
  });

  it('is used as before when its file exists, database or not', async () => {
    const dir = tempDir();
    const first = await load(dir);
    writeFileSync(path.join(dir, 'imageprep.sqlite'), 'data');
    expect(await load(dir)).toEqual(first);
  });

  it('is refused when the data folder cannot be listed', async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, 'x'), '');
    await expect(load(path.join(dir, 'x'))).rejects.toThrow(SecretsRefused);
  });
});

describe('writing the secrets file', () => {
  it('leaves no temporary file and replaces the target in one step', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'f.bin');
    writeAtomically(file, Buffer.from('one'));
    writeAtomically(file, Buffer.from('two'));
    expect(readdirSync(dir)).toEqual(['f.bin']);
    expect(readFileSync(file, 'utf8')).toBe('two');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
  });

  it('keeps no half-written file when the write fails, so the next start can try again', async () => {
    const dir = tempDir();
    const storage = fakeStorage({
      encryptStringAsync: async () => {
        throw new Error('keychain locked');
      },
    });
    await expect(load(dir, storage)).rejects.toThrow(/keychain is locked/);
    expect(readdirSync(dir)).toEqual([]);
    await expect(load(dir)).resolves.toBeTruthy();
  });

  it('cleans up when the rename fails', async () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, 'target'));
    expect(() => writeAtomically(path.join(dir, 'target'), Buffer.from('x'))).toThrow();
    expect(readdirSync(dir)).toEqual(['target']);
  });
});

describe('the handshake line with secrets', () => {
  it('stays one line under 4 KiB with the secrets', async () => {
    const line = handshakeLine({
      launch_token: newToken(),
      main_token: newToken(),
      allowed_origin: 'app://imageprep',
      install_dir: '/app/shared',
      secrets: { SECRET_KEY: 's'.repeat(64) },
    });
    expect(line.length).toBeLessThan(4096);
    expect(JSON.parse(line).secrets).toHaveProperty('SECRET_KEY');
  });
});

describe('the supervisor with the Node stub', () => {
  const secrets = { SECRET_KEY: 'S'.repeat(64) };

  it('sends the secrets in the handshake only, never argv or the environment', async () => {
    const { sidecar, logs } = supervise('report', secrets);
    sidecar.start();
    await until(() => logs.some((l) => l.startsWith('report ')));
    const report = JSON.parse(logs.find((l) => l.startsWith('report '))!.slice(7));
    expect(report).toMatchObject({
      keys: ['allowed_origin', 'install_dir', 'launch_token', 'main_token', 'secrets'],
      secret_names: ['SECRET_KEY'],
      secret_lengths: [64],
      token_lengths: [43, 43],
      in_argv: false,
      in_env: false,
      exec_argv: ['--disable-sigusr1'],
    });
    // On Windows one that the shell sets itself (`sidecarEnv`), always to the same value
    expect(report.env.filter((n: string) => n.startsWith('NODE'))).toEqual(
      process.platform === 'win32' ? ['NODE_PENDING_PIPE_INSTANCES'] : [],
    );
  });

  it('removes the secrets from anything the sidecar prints', async () => {
    const { sidecar, logs } = supervise('leak', secrets);
    sidecar.start();
    await until(() => sidecar.session !== null && logs.length > 0);
    expect(logs).toContain('debug [redacted] [redacted] [redacted]');
  });

  it('serves the launch-token check, restarts after a crash and gives up', async () => {
    const { sidecar } = supervise('ok', secrets);
    sidecar.start();
    await until(() => sidecar.session !== null);
    expect(await engineAnswers(sidecar.session!, 5000)).toBe('yes');
    await sidecar.stop();

    const states: string[] = [];
    const crashing = supervise('exit-before-ready', secrets, {
      maxRestarts: 1,
      onState: (s: { status: string }) => states.push(s.status),
    });
    crashing.sidecar.start();
    await until(() => states.at(-1) === 'failed');
    expect(states.filter((state) => state === 'failed')).toHaveLength(1);
  });
});
