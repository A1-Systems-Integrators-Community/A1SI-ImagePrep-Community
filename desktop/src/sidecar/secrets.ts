// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The Node engine's profile secrets (`SECRET_KEY`), kept by the shell: the engine has no keychain.
 * They are made on a profile's first start, stored encrypted with Electron's `safeStorage` in the data folder, and read
 * back on every start. Fails closed: encryption under no key of this person's (Linux without a keyring), none at all, or an
 * existing file that cannot be read stops the start, and a new secret is never made in place of a lost one.
 *
 * The asynchronous calls: the others block the app while the system asks for a password, and Electron 46 removes them.
 * These read what those wrote.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  readdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

/** The part of Electron's `safeStorage` used here. */
export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plain: string): Promise<Buffer>;
  /** `shouldReEncrypt`: the system has a newer key. */
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

export const SECRETS_FILE = 'profile-secrets.bin';
const NAMES = ['SECRET_KEY'] as const;

/**
 * Whether `encrypted` is under a key the system keeps for this person. **`isAsyncEncryptionAvailable` always says yes**
 * (Electron 45.8.2, `electron_api_safe_storage.cc`): on Linux without a keyring the text is encrypted all the same, with a
 * password every copy of Chromium has. What tells is the mark Chromium puts first: there `v10` is that password, `v11` the
 * Secret Service or KWallet and `v12` the desktop portal; on macOS and Windows `v10` is the keychain's or DPAPI's key.
 */
function underOwnKey(encrypted: Buffer, platform: NodeJS.Platform): boolean {
  const mark = encrypted.subarray(0, 3).toString('latin1');
  return platform === 'linux' ? mark === 'v11' || mark === 'v12' : mark === 'v10';
}

/** Files that do not make a profile: the secrets file's own temporary names and the sidecar's lock. */
const NOT_A_PROFILE = (name: string) => name === 'library.lock' || name.endsWith('.tmp');

/** The data folder already holds a profile (a database, a library...) if it holds anything but those. */
function holdsProfile(dataDir: string): boolean {
  try {
    return readdirSync(dataDir).some((name) => name !== SECRETS_FILE && !NOT_A_PROFILE(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new SecretsRefused('the data folder cannot be read');
  }
}

export class SecretsRefused extends Error {}

function generate(): Record<string, string> {
  return { SECRET_KEY: randomBytes(48).toString('base64url') };
}

/** A temporary name in the same folder (0600), fsync, rename: a crash leaves the old state, never half a file. */
export function writeAtomically(file: string, data: Buffer): void {
  const temp = `${file}.${process.pid}.tmp`;
  rmSync(temp, { force: true }); // a leftover of a crashed start with this pid
  const fd = openSync(temp, 'wx', 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    unlinkSync(temp);
    throw error;
  }
  closeSync(fd);
  try {
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

const NO_KEYRING =
  'this system has no keyring to keep the library’s secrets in, or it is locked: install and unlock one, such as GNOME Keyring or KWallet, then start ImagePrep again';
const LOCKED = 'the system keychain is locked: unlock it, then start ImagePrep again';

export async function loadProfileSecrets(
  dataDir: string,
  storage: SafeStorageLike,
  platform: NodeJS.Platform = process.platform,
): Promise<Record<string, string>> {
  if (!(await storage.isAsyncEncryptionAvailable())) {
    throw new SecretsRefused('the system keychain is not available');
  }
  const file = path.join(dataDir, SECRETS_FILE);
  const encrypt = async (text: string) => {
    const encrypted = await storage.encryptStringAsync(text).catch(() => {
      throw new SecretsRefused(LOCKED);
    });
    if (!underOwnKey(encrypted, platform)) throw new SecretsRefused(NO_KEYRING);
    return encrypted;
  };
  const keep = async (secrets: Record<string, string>) =>
    writeAtomically(file, await encrypt(JSON.stringify(secrets)));
  /** Electron asks the keychain once in a run and keeps the answer: trying again here would only hear it again. */
  const decrypt = async (stored: Buffer) => {
    try {
      return await storage.decryptStringAsync(stored);
    } catch (error) {
      if (/temporarily unavailable/i.test((error as Error).message))
        throw new SecretsRefused(LOCKED);
      // A keyring that is locked looks like one that lost its key: whether it gives a key at all tells them apart
      await encrypt('?');
      throw new SecretsRefused('the stored secrets cannot be decrypted');
    }
  };
  let stored: Buffer | null = null;
  try {
    stored = readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new SecretsRefused('the stored secrets cannot be read');
    }
  }
  if (stored) {
    if (!underOwnKey(stored, platform))
      throw new SecretsRefused('the stored secrets cannot be decrypted');
    const { result, shouldReEncrypt } = await decrypt(stored);
    let read: Record<string, unknown> = {};
    try {
      read = JSON.parse(result) as Record<string, unknown>;
    } catch {
      // the same refusal as for a file that holds something else
    }
    if (!NAMES.every((name) => typeof read[name] === 'string' && read[name])) {
      throw new SecretsRefused('the stored secrets cannot be decrypted');
    }
    const secrets = Object.fromEntries(NAMES.map((name) => [name, read[name] as string]));
    // The old key still reads it, so a failure here waits for the next start
    if (shouldReEncrypt) await keep(secrets).catch(() => undefined);
    return secrets;
  }
  // Secrets are made for a brand-new profile only: a profile whose secrets file is gone must not get new ones
  // (what was made with the old one would silently change); the start stops and says why.
  if (holdsProfile(dataDir)) {
    throw new SecretsRefused(
      `the data folder holds a profile but ${SECRETS_FILE} is missing: restore it from a backup, or move the data folder away to start a new profile`,
    );
  }
  const secrets = generate();
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  await keep(secrets);
  return secrets;
}
