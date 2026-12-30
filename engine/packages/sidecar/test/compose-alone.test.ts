// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// The app composed with no module: its answers are the contract's, field for field.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { appliedMigrations } from '@imageprep/db';
import { connectServer, encodePng, type ApiClient, type Json } from '@imageprep/testkit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { composeApp, type EngineApp } from '../src/index.js';
import { buildUploadWorker, LAUNCH, MAIN, SECRETS, cleanup, tempDir } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

vi.mock('../src/modules.host.generated.js', () => ({ HOST_MODULES: [] }));

const contract = fileURLToPath(new URL('../../contract/openapi.json', import.meta.url));
const { schemas } = (
  JSON.parse(readFileSync(contract, 'utf8')) as {
    components: { schemas: Record<string, { properties: object }> };
  }
).components;
const fieldsOf = (schema: string, ...without: string[]) =>
  Object.keys(schemas[schema]!.properties)
    .filter((name) => !without.includes(name))
    .sort();

let app: EngineApp;
let server: Server;
let client: ApiClient;
let dataDir: string;
beforeAll(async () => {
  let handler: EngineApp['listener'] = (_req, res) => res.end();
  server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const distDir = path.join(tempDir(), 'dist');
  await buildUploadWorker(distDir);
  dataDir = tempDir();
  app = await composeApp(
    {
      launchToken: LAUNCH,
      mainToken: MAIN,
      allowedOrigin: 'app://imageprep',
      host: `127.0.0.1:${port}`,
      dataDir,
      installDir: path.join(dataDir, 'shared'),
      secrets: SECRETS,
      env: 'desktop',
      log: () => {},
    },
    { distDir },
  );
  handler = app.listener;
  client = connectServer(`http://127.0.0.1:${port}`, LAUNCH, MAIN);
  await client.signIn();
}, limit(60_000));
afterAll(async () => {
  await app.close();
  await new Promise((resolve) => server.close(resolve));
  cleanup();
});

const ask = async (method: string, url: string, json?: Json) => {
  const r = await client.request({ method, path: url, auth: 'org', ...(json ? { json } : {}) });
  return { status: r.status, body: r.json() as any };
};
const fields = (value: object) => Object.keys(value).sort();

describe('the engine with no module', () => {
  it('has its own migrations and its own 74 presets', async () => {
    expect(appliedMigrations(path.join(dataDir, 'imageprep.sqlite3'))).toEqual(['0001_tables']);
    expect((await ask('GET', '/api/v1/presets/?category=all')).body).toHaveLength(74);
    // nor does it make a folder it has no use for
    expect(existsSync(path.join(dataDir, 'shared'))).toBe(false);
  });

  it('answers a preset, a picture and a job with the fields of the contract, and no other', async () => {
    const preset = await ask('POST', '/api/v1/presets/', { name: 'Mine' });
    expect(fields(preset.body)).toEqual(fieldsOf('ProcessingPreset'));
    const [listed] = (await ask('GET', '/api/v1/presets/')).body;
    expect(fields(listed)).toEqual(fieldsOf('ProcessingPresetList'));

    const pixels = { width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(120) };
    const picture = await client.bring('a.png', Buffer.from(encodePng(pixels)));
    expect(picture.status).toBe(200);
    expect(fields(picture.body)).toEqual(fieldsOf('ImageDetail'));
    const { results } = (await ask('GET', '/api/v1/images/')).body;
    // only a deleted picture says when the purge takes it
    expect(fields(results[0])).toEqual(fieldsOf('Image', 'purge_at'));

    const job = await ask('POST', '/api/v1/jobs/', {
      image_ids: [String(picture.body.id)],
      preset_id: preset.body.id,
    });
    const own = ['preset_id', 'preset_name', 'image_ids'];
    const identity = 'id organization name is_system category platform created_at updated_at';
    expect(fields(job.body.options_snapshot)).toEqual(
      [...fieldsOf('ProcessingPreset', ...identity.split(' ')), ...own].sort(),
    );
  });

  it('knows no other kind of file, option or address', async () => {
    const sketch = await client.bring('a.skt', Buffer.from('SKT1 a sketch'));
    expect(sketch.body.code).toBe('unsupported_type');
    const preset = await ask('POST', '/api/v1/presets/', { name: 'Stamped', stamp: true });
    expect(preset.status).toBe(201);
    expect(preset.body).not.toHaveProperty('stamp');
    const none = await client.request({ path: '/api/v1/boards/', auth: 'org' });
    expect([none.status, none.json()]).toEqual([404, { detail: 'Not found.' }]);
  });
});
