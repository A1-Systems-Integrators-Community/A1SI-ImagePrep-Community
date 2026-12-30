// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** A stub app for these tests (the real one is `compose.ts`): the launch gate's shape and `/health/`, nothing else. */
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig, EngineApp } from '../src/app.js';

const LAUNCH_TOKEN_HEADER = 'x-imageprep-launch-token';

function sameBytes(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  extra: Record<string, string> = {},
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
    ...extra,
  });
  res.end(text);
}

export function createStubApp(config: AppConfig): EngineApp {
  const listener = (req: IncomingMessage, res: ServerResponse): void => {
    const cors = { 'Access-Control-Allow-Origin': config.allowedOrigin, Vary: 'Origin' };
    const refuse = () => send(res, 403, { code: 'launch_refused', detail: 'Launch refused.' });
    if (req.headers.host !== config.host) return refuse();
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...cors, 'Access-Control-Allow-Headers': '*' });
      return void res.end();
    }
    const token = req.headers[LAUNCH_TOKEN_HEADER];
    if (typeof token !== 'string' || !sameBytes(token, config.launchToken)) return refuse();
    const path = (req.url ?? '').split('?')[0];
    if (path === '/health/') return send(res, 200, { status: 'ok' }, cors);
    send(res, 404, { detail: 'Not found.', code: 'not_found' }, cors);
  };
  return { listener, close: async () => {} };
}
