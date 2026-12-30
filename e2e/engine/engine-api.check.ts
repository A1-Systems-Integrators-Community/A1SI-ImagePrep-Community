// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The API as every engine must answer it, over Node's `fetch` (the launch token is read from its file and never
 * printed, never given to Playwright's request API, whose failures record request headers): the gate, the local
 * account, and one import, flip and download. Serial: each test uses what the one before made.
 */
import { expect, test } from '@playwright/test';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAIN_HEADER, mainToken } from '../helpers/launch';
import { PORTS, TOKEN_FILE } from './stack.mjs';

const engine = (process.env.ENGINE ?? 'stub') as keyof typeof PORTS;
const BASE = `http://127.0.0.1:${PORTS[engine] ?? PORTS.stub}`;
const LAUNCH = 'X-ImagePrep-Launch-Token';

function token(): string {
  const value = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  if (!value) throw new Error(`no launch token in ${TOKEN_FILE}: make desktop-token`);
  return value;
}

async function call(path: string, init: RequestInit & { session?: string; org?: string } = {}) {
  const headers = new Headers(init.headers);
  headers.set(LAUNCH, token());
  if (init.session) headers.set('Authorization', `Bearer ${init.session}`);
  if (init.org) headers.set('X-Organization-Id', init.org);
  return fetch(BASE + path, { ...init, headers, redirect: 'error' });
}

/** The 24 bytes of a PNG's signature and IHDR give its size. */
function pngSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test.describe.serial(`the ${engine} engine's API`, () => {
  let session = '';
  let org = '';

  test('the gate refuses a request with no token or a foreign Origin, and says why', async () => {
    const bare = await fetch(`${BASE}/health/`);
    expect(bare.status).toBe(403);
    expect(await bare.json()).toEqual({ code: 'launch_refused' });
    const foreign = await call('/health/', { headers: { Origin: 'http://evil.example' } });
    expect(foreign.status).toBe(403);
  });

  test('health answers with the token', async () => {
    const res = await call('/health/');
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('ok');
  });

  test('the first run has no account, and setup without a password signs in', async () => {
    const status = await (await call('/api/v1/local/status/')).json();
    expect(status.exists).toBe(false);
    const res = await call('/api/v1/local/setup/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password_protected: false, name: 'Engine Check' }),
    });
    expect(res.status).toBe(201);
    session = (await res.json()).session.token;
    expect(session.length).toBeGreaterThan(20);
    const me = await (await call('/api/v1/user/me/', { session })).json();
    expect(me.first_name).toBe('Engine Check');
    org = String(me.memberships[0].organization.id);
  });

  test('an import, a horizontal flip and the output download: the file is a PNG of the same size', async () => {
    const source = fileURLToPath(
      new URL('../../engine/conformance/fixtures/gradient.png', import.meta.url),
    );
    const original = fs.readFileSync(source);
    const size = pngSize(original);
    const up = await call('/api/v1/images/import/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [MAIN_HEADER]: mainToken() },
      body: JSON.stringify({ paths: [source] }),
      session,
      org,
    });
    expect(up.status).toBe(200);
    const image = (await up.json()).results[0].id as string;

    const made = await call('/api/v1/jobs/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image_ids: [image],
        output_format: 'png',
        quality: 90,
        flip_horizontal: true,
      }),
      session,
      org,
    });
    expect(made.status).toBe(201);
    const job = (await made.json()).id as string;

    const deadline = Date.now() + 60_000;
    let state = '';
    while (Date.now() < deadline) {
      state = (await (await call(`/api/v1/jobs/${job}/`, { session, org })).json()).status;
      if (!['pending', 'running'].includes(state)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(state).toBe('completed');

    const outputs = (await (
      await call(`/api/v1/images/${image}/outputs/`, { session, org })
    ).json()) as { id: string }[];
    expect(outputs).toHaveLength(1);
    const file = await call(`/api/v1/images/${image}/outputs/${outputs[0]!.id}/file/`, {
      session,
      org,
    });
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('image/png');
    expect(pngSize(Buffer.from(await file.arrayBuffer()))).toEqual(size);
  });
});
