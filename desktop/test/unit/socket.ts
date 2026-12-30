// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** An address as the engine's: a pipe on Windows, else a socket file. */
export const newSocket = (): string => {
  const name = randomBytes(16).toString('hex');
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\imageprep-${name}`
    : path.join(tmpdir(), `ip-${name.slice(0, 12)}`);
};

/** Starts `server` on one (removed when it closes) and answers where. */
export async function onSocket(server: Server): Promise<string> {
  const socketPath = newSocket();
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  return socketPath;
}
