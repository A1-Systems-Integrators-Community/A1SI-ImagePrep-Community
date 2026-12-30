// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Calls from the main process to the sidecar's routes that take the main-only token: the path routes, and the progress
 * and Cancel of the work those do. Node's `http`, not Electron's
 * `net` or `fetch`: Electron's requests pass the session's request filter, which strips every `X-ImagePrep-Main-*`
 * header (policy/headers.ts), so the token can't leave any other way.
 */
import { engineRequest } from '../sidecar/request';
import type { SidecarSession } from '../sidecar/supervisor';
import type { CallContext } from './validate';

export interface MainResponse {
  status: number;
  body: unknown;
}

export type MainCall = (
  session: SidecarSession,
  context: CallContext,
  route: string,
  body: unknown,
  limit?: CallLimit,
) => Promise<MainResponse>;

export interface CallLimit {
  /** How long the socket may be silent; null for work that takes as long as it takes. */
  timeoutMs: number | null;
  /** The most the answer may be; `MAX_RESPONSE` when not given. */
  maxResponse?: number;
}

/** A call that copies a library or a folder: nothing comes back until it is done, however long that is, and a call
 *  given up on would still be running. The sidecar ending ends it. */
export const UNTIMED: CallLimit = { timeoutMs: null };

/** The main token alone, so these work after a lock: an import's or export's progress and Cancel, and `busy`. */
export type TransferCall = (
  session: SidecarSession,
  route: string,
  method: 'GET' | 'POST',
) => Promise<MainResponse>;

const MAX_RESPONSE = 1024 * 1024;
const TIMEOUT_MS = 60 * 60 * 1000;
/** These answer from memory at once: one that hangs is asked again. */
const TRANSFER_TIMEOUT_MS = 5000;

function exchange(
  session: SidecarSession,
  route: string,
  options: {
    method: 'GET' | 'POST';
    headers: Record<string, string | number>;
    timeoutMs: number | null;
    maxResponse?: number;
    payload?: Buffer;
  },
): Promise<MainResponse> {
  return new Promise((resolve, reject) => {
    const req = engineRequest(session, {
      method: options.method,
      path: route,
      timeoutMs: options.timeoutMs ?? undefined,
      headers: { ...options.headers, 'X-ImagePrep-Main-Token': session.mainToken },
    });
    req.on('response', (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > (options.maxResponse ?? MAX_RESPONSE))
          req.destroy(new Error('response too large'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          // A body that isn't JSON is a failure with no code.
        }
        resolve({ status: response.statusCode ?? 0, body: parsed });
      });
      response.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(options.payload);
  });
}

export const callSidecar: MainCall = (session, context, route, body, limit) => {
  const payload = Buffer.from(JSON.stringify(body));
  return exchange(session, route, {
    method: 'POST',
    timeoutMs: limit?.timeoutMs === null ? null : (limit?.timeoutMs ?? TIMEOUT_MS),
    maxResponse: limit?.maxResponse,
    payload,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': payload.length,
      Authorization: `Bearer ${context.sessionToken}`,
      'X-Organization-Id': context.organizationId,
    },
  });
};

export const callTransfer: TransferCall = (session, route, method) =>
  exchange(session, route, {
    method,
    timeoutMs: TRANSFER_TIMEOUT_MS,
    // an empty POST says so, or Node would send it chunked
    headers: method === 'POST' ? { 'Content-Length': 0 } : {},
  });

/** What the engine's queue holds of what someone asked for, and what share of its pictures is done (null: not jobs). */
export interface EngineWork {
  busy: boolean;
  progress: number | null;
}

/** Null when the engine can't say. */
export async function engineWork(
  session: SidecarSession | null,
  ask: TransferCall = callTransfer,
): Promise<EngineWork | null> {
  if (!session) return null;
  try {
    const answer = await ask(session, '/api/v1/library/busy/', 'GET');
    const { busy, progress } = (answer.body ?? {}) as { busy?: unknown; progress?: unknown };
    if (answer.status !== 200 || typeof busy !== 'boolean') return null;
    const share = typeof progress === 'number' && progress >= 0 && progress <= 1 ? progress : null;
    return { busy, progress: share };
  } catch {
    return null;
  }
}

/** Whether the engine's queue holds work someone asked for; null when it can't say. */
export const engineBusy = async (
  session: SidecarSession | null,
  ask?: TransferCall,
): Promise<boolean | null> => (await engineWork(session, ask))?.busy ?? null;
