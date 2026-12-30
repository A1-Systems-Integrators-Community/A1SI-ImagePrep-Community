// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The shell to sidecar handshake.
 *
 * 1. The shell writes ONE JSON line to the sidecar's stdin, at most 4 KiB:
 *    `{"launch_token": "...", "main_token": "...", "allowed_origin": "app://imageprep",
 *    "install_dir": "/...", "secrets": {"SECRET_KEY": "..."}, "resumed"?: true}` (`install_dir`: the folder that all
 *    profiles of this install share, `profiles.ts`; the secrets from `safeStorage`, `secrets.ts`; `resumed` when it takes
 *    the place of an engine that ended during this run).
 *    The tokens and secrets are never in argv, the environment, a URL or a log.
 * 2. The sidecar writes `STARTING {"step": "..."}` on stdout before each part of its start that may take long, then
 *    `READY {"socket": "..."}`: a socket in a folder only this user can open, or a named pipe on Windows. No port.
 * 3. stdin stays open: its end tells the sidecar the shell is gone.
 */
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { START_STEPS, type StartStep } from './state';

export const HANDSHAKE_MAX_BYTES = 4096;

export interface Handshake {
  launch_token: string;
  main_token: string;
  allowed_origin: string;
  install_dir: string;
  /** The profile's secrets; the engine refuses to start without them. */
  secrets?: Record<string, string>;
  resumed?: true;
}

/** 32 random bytes, base64url: 43 characters. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function handshakeLine(handshake: Handshake): string {
  const line = `${JSON.stringify(handshake)}\n`;
  if (Buffer.byteLength(line) > HANDSHAKE_MAX_BYTES) throw new Error('handshake over 4 KiB');
  return line;
}

/** The JSON object after `word` on a line that starts with it; null for any other line; undefined for a line that holds none. */
function told(word: string, line: string): Record<string, unknown> | null | undefined {
  const match = new RegExp(`^${word} (.*)$`).exec(line.replace(/\r$/, ''));
  if (!match) return null;
  try {
    const value: unknown = JSON.parse(match[1]);
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The step a `STARTING` line names; null for any other line, a step this shell doesn't know included. */
export function parseStep(line: string): StartStep | null {
  const step = told('STARTING', line)?.step;
  return START_STEPS.find((known) => known === step) ?? null;
}

const PIPE = /^\\\\\.\\pipe\\imageprep-[0-9a-f]{32}$/;

/** The socket a `READY` line names; null for any other line; throws for a `READY` line it cannot use. */
export function parseReady(
  line: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const ready = told('READY', line);
  if (ready === null) return null;
  const socket = ready?.socket;
  const usable =
    typeof socket === 'string' &&
    (platform === 'win32'
      ? PIPE.test(socket)
      : path.posix.isAbsolute(socket) && !socket.includes('\0'));
  if (!usable) throw new Error('unusable READY line from the sidecar');
  return socket;
}
