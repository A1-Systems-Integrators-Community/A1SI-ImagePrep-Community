// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A stand-in for the engine: just enough of the API (the launch gate, the local
// account, one import, a flip job on a PNG and its output) to prove the harness against the recorded
// `proof` trace. It is not a model of the engine; `bootServer({ factory })` replaces it with the real one.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { EngineHandle, EngineStartOptions } from './server.js';

interface StoredImage {
  id: string;
  filename: string;
  bytes: Buffer;
}
interface StoredOutput {
  id: string;
  imageId: string;
  jobId: string;
  filename: string;
  bytes: Buffer;
  width: number;
  height: number;
}

// The security headers on every answer the gate lets through (the gate's own 403 carries none).
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

const ALLOWED_ORIGINS = ['http://localhost:3004', 'http://127.0.0.1:3004'];

function equalToken(a: string | undefined, b: string): boolean {
  const x = Buffer.from(a ?? '');
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function flipHorizontal(bytes: Buffer): { bytes: Buffer; width: number; height: number } {
  const src = PNG.sync.read(bytes);
  const out = new PNG({ width: src.width, height: src.height });
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      src.data.copy(
        out.data,
        (y * src.width + x) * 4,
        (y * src.width + (src.width - 1 - x)) * 4,
        (y * src.width + (src.width - x)) * 4,
      );
    }
  }
  return { bytes: PNG.sync.write(out), width: src.width, height: src.height };
}

export async function startStub(options: EngineStartOptions): Promise<EngineHandle> {
  const sessions = new Set<string>();
  const images = new Map<string, StoredImage>();
  const jobs = new Map<string, { id: string; image: string; snapshot: Record<string, unknown> }>();
  const outputs = new Map<string, StoredOutput>();
  let account: { name: string } | null = null;
  let port = 0;

  const reply = (
    res: http.ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ) => {
    const data = Buffer.from(JSON.stringify(body));
    const gate = status === 403 && (body as { code?: string }).code === 'launch_refused';
    res.writeHead(status, {
      ...(gate ? {} : SECURITY_HEADERS),
      'Content-Type': 'application/json',
      'Content-Length': data.length,
      ...headers,
    });
    res.end(data);
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    // The gate is first: before routing and before the body is read.
    const host = req.headers.host;
    const origin = req.headers.origin;
    const preflight = req.method === 'OPTIONS' && req.headers['access-control-request-method'];
    const allowed =
      (host === `127.0.0.1:${port}` || host === `localhost:${port}`) &&
      (origin === undefined || ALLOWED_ORIGINS.includes(origin)) &&
      (preflight ||
        equalToken(
          req.headers['x-imageprep-launch-token'] as string | undefined,
          options.launchToken,
        ));
    if (!allowed)
      return reply(res, 403, { code: 'launch_refused' }, { 'Cache-Control': 'no-store' });
    if (preflight) {
      res.writeHead(204);
      return res.end();
    }

    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const p = url.pathname;
    const method = req.method ?? 'GET';
    const noStore = { 'Cache-Control': 'no-store' };
    const authed = () => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const signedIn = () => {
      const t = authed();
      return t !== undefined && sessions.has(t);
    };
    const session = () => {
      const t = randomBytes(32).toString('base64url');
      sessions.add(t);
      return {
        expires_at: new Date(Date.now() + 12 * 3600_000).toISOString(),
        idle_minutes: null,
        token: t,
      };
    };

    if (method === 'GET' && p === '/health/')
      return reply(res, 200, { status: 'ok', git_sha: 'stub' });
    if (method === 'GET' && p === '/api/v1/local/status/') {
      return reply(
        res,
        200,
        {
          exists: account !== null,
          password_protected: false,
          retry_after: 0,
          secrets_in_file: false,
        },
        noStore,
      );
    }
    if (method === 'POST' && p === '/api/v1/local/setup/') {
      const body = JSON.parse(raw.toString() || '{}') as { name?: string };
      account = { name: body.name ?? 'Local' };
      return reply(res, 201, { session: session(), recovery_code: null }, noStore);
    }
    if (method === 'POST' && p === '/api/v1/local/unlock/') {
      return account
        ? reply(res, 200, { session: session() }, noStore)
        : reply(res, 404, { detail: 'No account.', code: 'no_account' }, noStore);
    }
    if (!signedIn())
      return reply(res, 401, {
        detail: 'Authentication credentials were not provided.',
        code: 'not_authenticated',
      });

    if (method === 'GET' && p === '/api/v1/user/me/') {
      const name = account?.name ?? 'Local';
      return reply(res, 200, {
        id: 1,
        username: 'local-stub',
        email: '',
        first_name: name,
        last_name: '',
        date_joined: new Date().toISOString(),
        memberships: [
          {
            id: 1,
            organization: { id: 1, name, slug: name.toLowerCase() },
            role: 'owner',
            joined_at: new Date().toISOString(),
          },
        ],
      });
    }
    if (method === 'POST' && p === '/api/v1/images/import/') {
      if (!equalToken(req.headers['x-imageprep-main-token'] as string, options.mainToken))
        return reply(res, 403, { detail: "This route is for the app's main process only." });
      const { paths } = JSON.parse(raw.toString()) as { paths?: string[] };
      if (!paths?.length) return reply(res, 400, { paths: ['This field is required.'] });
      const results = paths.map((file, index) => {
        const image: StoredImage = {
          id: randomUUID(),
          filename: path.basename(file),
          bytes: readFileSync(file),
        };
        images.set(image.id, image);
        return { index, status: 'ok', id: image.id, duplicate: false };
      });
      return reply(res, 200, { results, stopped: null });
    }
    const imageMatch = /^\/api\/v1\/images\/([0-9a-f-]{36})\/$/.exec(p);
    if (method === 'GET' && imageMatch) {
      const image = images.get(imageMatch[1]!);
      if (!image) return reply(res, 404, { detail: 'Not found.' });
      return reply(res, 200, {
        id: image.id,
        filename: image.filename,
        content_type: 'image/png',
      });
    }
    if (method === 'POST' && p === '/api/v1/jobs/') {
      const body = JSON.parse(raw.toString()) as {
        image_ids?: string[];
        output_format?: string;
        quality?: number;
        flip_horizontal?: boolean;
      };
      if (!body.output_format || !body.quality) {
        return reply(res, 400, {
          non_field_errors: [
            "When 'preset_id' is not provided, 'output_format' and 'quality' are required.",
          ],
        });
      }
      const image = images.get(body.image_ids?.[0] ?? '');
      if (!image) return reply(res, 400, { image_ids: ['Image not found.'] });
      const flipped = flipHorizontal(image.bytes);
      const job = {
        id: randomUUID(),
        image: image.id,
        snapshot: {
          output_format: body.output_format,
          quality: body.quality,
          flip_horizontal: !!body.flip_horizontal,
        },
      };
      jobs.set(job.id, job);
      const out: StoredOutput = {
        id: randomUUID(),
        imageId: image.id,
        jobId: job.id,
        filename: `${image.filename.replace(/\.[^.]+$/, '')}_Custom (inline)_${flipped.width}x${flipped.height}.png`,
        bytes: flipped.bytes,
        width: flipped.width,
        height: flipped.height,
      };
      outputs.set(out.id, out);
      return reply(res, 201, {
        id: job.id,
        status: 'pending',
        total_images: 1,
        options_snapshot: job.snapshot,
      });
    }
    const jobMatch = /^\/api\/v1\/jobs\/([0-9a-f-]{36})\/$/.exec(p);
    if (method === 'GET' && jobMatch) {
      const job = jobs.get(jobMatch[1]!);
      if (!job) return reply(res, 404, { detail: 'Not found.' });
      return reply(res, 200, {
        id: job.id,
        status: 'completed',
        total_images: 1,
        completed_images: 1,
        failed_images: 0,
        options_snapshot: job.snapshot,
      });
    }
    const outputsMatch = /^\/api\/v1\/images\/([0-9a-f-]{36})\/outputs\/$/.exec(p);
    if (method === 'GET' && outputsMatch) {
      const list = [...outputs.values()].filter((o) => o.imageId === outputsMatch[1]);
      return reply(
        res,
        200,
        list.map((o) => ({
          id: o.id,
          source: o.imageId,
          job: o.jobId,
          format: 'png',
          width: o.width,
          height: o.height,
          file_size: o.bytes.length,
        })),
      );
    }
    const fileMatch = /^\/api\/v1\/images\/[0-9a-f-]{36}\/outputs\/([0-9a-f-]{36})\/file\/$/.exec(
      p,
    );
    if (method === 'GET' && fileMatch) {
      const out = outputs.get(fileMatch[1]!);
      if (!out) return reply(res, 404, { detail: 'Not found.' });
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'image/png',
        'Content-Length': out.bytes.length,
        'Cache-Control': 'private, max-age=3600',
        'Content-Disposition': `inline; filename="${out.filename}"`,
      });
      return res.end(out.bytes);
    }
    return reply(res, 404, { detail: 'Not found.' });
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error: Error) => {
      if (!res.headersSent) reply(res, 500, { detail: error.message });
      else res.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
