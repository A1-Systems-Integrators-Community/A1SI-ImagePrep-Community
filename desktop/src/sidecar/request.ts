// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The one way to the engine: its private socket (a named pipe on Windows), with this run's launch token. Node's `http`,
 * so no request of ours passes Chromium's network, its proxy settings or the session's filter. Each request has a
 * connection of its own: a socket on this machine costs nothing to open, and a kept one can be closed by the engine at
 * the moment it is used again.
 */
import { request, type Agent, type ClientRequest } from 'node:http';
import type { SidecarSession } from './supervisor';

export interface EngineRequest {
  method: string;
  /** The path and query. */
  path: string;
  headers?: Record<string, string | number>;
  signal?: AbortSignal;
  /** How long the connection may be silent. */
  timeoutMs?: number;
  /** Bounds how many run at once; without one, each has a connection of its own at once. */
  agent?: Agent;
}

export function engineRequest(
  session: Pick<SidecarSession, 'socketPath' | 'launchToken'>,
  options: EngineRequest,
): ClientRequest {
  const { timeoutMs, signal, agent = false } = options;
  return request({
    socketPath: session.socketPath,
    // The engine's gate takes this `Host` alone (`SOCKET_HOST` in its `run.ts`).
    host: 'localhost',
    method: options.method,
    path: options.path,
    agent,
    ...(signal && { signal }),
    ...(timeoutMs !== undefined && { timeout: timeoutMs }),
    headers: { ...options.headers, 'X-ImagePrep-Launch-Token': session.launchToken },
  });
}

/**
 * Whether a failure was in the connecting: the engine never had the request, whatever it asked for. It may be too busy to
 * take another connection, on its way out, or gone.
 */
export const neverSent = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException | null)?.syscall === 'connect';

export type Answer = 'yes' | 'no' | 'gone';

/** Whether the engine answers `GET /health/live/` in time; `gone` when its address is, so that it can answer nobody. */
export function engineAnswers(session: SidecarSession, timeoutMs: number): Promise<Answer> {
  return new Promise((resolve) => {
    const asked = engineRequest(session, {
      method: 'GET',
      path: '/health/live/',
      signal: AbortSignal.timeout(timeoutMs),
    });
    asked.on('error', (error: NodeJS.ErrnoException) =>
      resolve(error.code === 'ENOENT' ? 'gone' : 'no'),
    );
    asked.on('response', (response) => {
      response.on('error', () => {});
      response.resume();
      resolve(response.statusCode === 200 ? 'yes' : 'no');
    });
    asked.end();
  });
}
