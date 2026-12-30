// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The shell to sidecar handshake: ONE JSON line on stdin, at most 4 KiB, validated before anything else starts.
 *
 *   {"launch_token", "main_token", "allowed_origin", "install_dir", "secrets": {"SECRET_KEY"}, "resumed"?: true}
 *
 * The tokens are 32 random bytes in base64url, new for every run of the app; an engine that takes the place of one that
 * ended is given the same, and `resumed`. `install_dir` is the absolute path of the folder that all profiles of this
 * install share (the profile's own is an argument, `--data-dir`). The secret comes from Electron's `safeStorage`
 * in the shell's main process (the engine holds no keychain). No error here quotes a value.
 */
import path from 'node:path';
import type { Readable } from 'node:stream';

export const HANDSHAKE_MAX_BYTES = 4096;
export const MIN_TOKEN_CHARS = 32;
const TOKEN = /^[A-Za-z0-9_-]+$/;
const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/;

export interface Secrets {
  SECRET_KEY: string;
}

export interface Handshake {
  launchToken: string;
  mainToken: string;
  allowedOrigin: string;
  /** Absolute. */
  installDir: string;
  /** Unvalidated here: `parseSecrets` decides (a bad value is exit 3, not 2). */
  secrets: unknown;
  resumed: boolean;
}

export class HandshakeError extends Error {}
export class SecretsError extends Error {}

/** Reads up to the first newline; the rest of stdin is left flowing and ignored. */
export function readHandshakeLine(
  stream: Readable,
  timeoutMs = 30_000,
  max = HANDSHAKE_MAX_BYTES,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const finish = (error: HandshakeError | null, line = '') => {
      clearTimeout(timer);
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onEnd);
      // Keep stdin flowing: its end is how the shell says it is gone.
      stream.on('data', () => {});
      if (error) reject(error);
      else resolve(line);
    };
    const onData = (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      const all = Buffer.concat(chunks);
      total = all.length;
      const newline = all.indexOf(0x0a);
      if (newline >= 0) {
        // The line and its newline together are the 4 KiB.
        if (newline + 1 > max)
          return finish(new HandshakeError('the handshake is longer than 4 KiB'));
        return finish(null, all.subarray(0, newline).toString('utf8'));
      }
      if (total >= max) finish(new HandshakeError('the handshake is longer than 4 KiB'));
    };
    const onEnd = () => finish(new HandshakeError('the handshake is not one complete line'));
    const timer = setTimeout(
      () => finish(new HandshakeError('no handshake arrived in time')),
      timeoutMs,
    );
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onEnd);
  });
}

export function isToken(value: unknown): value is string {
  return typeof value === 'string' && value.length >= MIN_TOKEN_CHARS && TOKEN.test(value);
}

export function parseHandshake(line: string): Handshake {
  let data: unknown;
  try {
    data = JSON.parse(line);
  } catch {
    // Not the parser's message: it can quote the line, tokens included.
    throw new HandshakeError('the handshake is not JSON');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new HandshakeError('the handshake is not an object');
  }
  const fields = data as Record<string, unknown>;
  const required = ['launch_token', 'main_token', 'allowed_origin', 'install_dir'];
  if (
    !required.every((name) => name in fields) ||
    !Object.keys(fields).every((name) => [...required, 'secrets', 'resumed'].includes(name))
  ) {
    throw new HandshakeError(
      'the handshake must hold launch_token, main_token, allowed_origin, install_dir and secrets',
    );
  }
  for (const name of ['launch_token', 'main_token'] as const) {
    if (!isToken(fields[name])) throw new HandshakeError(`${name} is short or malformed`);
  }
  if (fields.launch_token === fields.main_token) {
    throw new HandshakeError('launch_token and main_token must differ');
  }
  if (fields.resumed !== undefined && typeof fields.resumed !== 'boolean') {
    throw new HandshakeError('resumed is not true or false');
  }
  const origin = fields.allowed_origin;
  if (typeof origin !== 'string' || !ORIGIN.test(origin)) {
    throw new HandshakeError('allowed_origin is not an origin');
  }
  const installDir = fields.install_dir;
  if (typeof installDir !== 'string' || !path.isAbsolute(installDir) || installDir.includes('\0')) {
    throw new HandshakeError('install_dir is not an absolute path');
  }
  return {
    launchToken: fields.launch_token as string,
    mainToken: fields.main_token as string,
    allowedOrigin: origin,
    installDir,
    secrets: fields.secrets,
    resumed: fields.resumed === true,
  };
}

/** The profile's secret, a string of 32 to 512 characters, and nothing else. */
export function parseSecrets(value: unknown): Secrets {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SecretsError('the handshake carries no secrets');
  }
  const { SECRET_KEY: secret, ...more } = value as Record<string, unknown>;
  if (Object.keys(more).length > 0) throw new SecretsError('SECRET_KEY is the only secret');
  if (typeof secret !== 'string' || secret.length < 32 || secret.length > 512) {
    throw new SecretsError('SECRET_KEY is missing, short or too long');
  }
  return { SECRET_KEY: secret };
}
