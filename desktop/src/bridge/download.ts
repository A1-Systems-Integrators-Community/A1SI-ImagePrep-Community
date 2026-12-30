// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * A download that goes to disk in the main process as it arrives, so a many-gigabyte ZIP is never held in memory.
 * Node's `http` with the launch token and the page's session. **Not the main token:** these routes don't require it,
 * and it goes only where it is needed (`main-call.ts`). The bytes go to a new file beside the target (never through a
 * link) and replace it only once every byte has arrived.
 */
import { randomBytes } from 'node:crypto';
import { open, realpath, rename, unlink } from 'node:fs/promises';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { engineRequest } from '../sidecar/request';
import type { SidecarSession } from '../sidecar/supervisor';
import type { CallContext } from './validate';

export interface DownloadSource {
  status: number;
  headers: IncomingHttpHeaders;
  /** The JSON of a refusal (bounded), or null. */
  errorBody(): Promise<unknown>;
  /** Streams the body into `target` and returns the bytes written; rejects with nothing left behind. */
  saveTo(target: string): Promise<number>;
  discard(): void;
}

export type Downloader = (
  session: SidecarSession,
  context: CallContext,
  route: string,
  signal: AbortSignal,
) => Promise<DownloadSource>;

const HEADER_TIMEOUT_MS = 10 * 60 * 1000;
/** No byte for this long while writing ends the download. */
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ERROR_BODY = 64 * 1024;

class Incomplete extends Error {}

export const openDownload: Downloader = (session, context, route, signal) =>
  new Promise((resolve, reject) => {
    const req = engineRequest(session, {
      method: 'GET',
      path: route,
      signal,
      timeoutMs: HEADER_TIMEOUT_MS,
      headers: {
        Authorization: `Bearer ${context.sessionToken}`,
        'X-Organization-Id': context.organizationId,
      },
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.on('response', (response) => {
      // The save dialog may stay open for any time: the clock starts again when the body is read.
      req.setTimeout(0);
      // A failure while the body waits is found when it is read.
      response.on('error', () => undefined);
      resolve(source(response));
    });
    req.end();
  });

function source(response: IncomingMessage): DownloadSource {
  return {
    status: response.statusCode ?? 0,
    headers: response.headers,
    discard: () => void response.destroy(),
    async errorBody() {
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of response as AsyncIterable<Buffer>) {
          size += chunk.length;
          if (size > MAX_ERROR_BODY) return null;
          chunks.push(chunk);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
      } catch {
        return null;
      }
    },
    saveTo: (target) => saveTo(response, target),
  };
}

async function saveTo(response: IncomingMessage, target: string): Promise<number> {
  const part = path.join(path.dirname(target), `.imageprep-${randomBytes(8).toString('hex')}.part`);
  let created = false;
  let bytes = 0;
  try {
    const handle = await open(part, 'wx');
    created = true;
    response.socket?.setTimeout(IDLE_TIMEOUT_MS, () => response.destroy(new Incomplete()));
    await pipeline(
      response,
      async function* count(chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          bytes += chunk.length;
          yield chunk;
        }
      },
      handle.createWriteStream(),
    );
    const declared = response.headers['content-length'];
    if (!response.complete || (declared !== undefined && Number(declared) !== bytes)) {
      throw new Incomplete();
    }
    await rename(part, target);
    return bytes;
  } catch (error) {
    response.destroy();
    if (created) await unlink(part).catch(() => undefined);
    throw error;
  }
}

/** The code the page gets for a download that did not reach the disk. */
export function writeFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'insufficient_space';
  if (['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR', 'EISDIR', 'EBUSY'].includes(code ?? '')) {
    return 'unwritable';
  }
  return 'incomplete';
}

/** True when `target` would be written inside `folder` (by their real paths). */
export async function insideFolder(target: string, folder: string): Promise<boolean> {
  try {
    const [parent, root] = await Promise.all([realpath(path.dirname(target)), realpath(folder)]);
    const relative = path.relative(root, parent);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  } catch {
    // A folder that is not there holds nothing; a write into a missing one fails by itself.
    return false;
  }
}

const FALLBACK: Record<string, string> = {
  image: 'image',
  variants: 'variants.zip',
  batch: 'batch.zip',
  platform: 'batch.zip',
  job: 'outputs.zip',
};

/** The name in `Content-Disposition`, made safe to offer in a save dialog (a suggestion: the user chooses). */
export function suggestedName(
  headers: IncomingHttpHeaders,
  kind: string,
  fallback = FALLBACK[kind] ?? 'download',
): string {
  const header = headers['content-disposition'] ?? '';
  let name = '';
  const encoded = /filename\*\s*=\s*utf-8''([^;]+)/i.exec(header);
  if (encoded) {
    try {
      name = decodeURIComponent(encoded[1].trim());
    } catch {
      name = '';
    }
  }
  if (!name) name = /filename\s*=\s*"((?:\\.|[^"\\])*)"/i.exec(header)?.[1] ?? '';
  const safe = name
    // Characters no file name may hold on Windows, and every control or direction mark.
    .replace(/[<>:"/\\|?*]|\p{Cc}|\p{Cf}/gu, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!safe) return fallback;
  const extension = path.extname(safe).slice(0, 16);
  return safe.length > 200 ? safe.slice(0, 200 - extension.length) + extension : safe;
}
