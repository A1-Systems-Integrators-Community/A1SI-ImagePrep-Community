// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Runs the contract fuzz against a booted engine: two passes, one through the development launcher (every operation, the
// account reset between them when a request destroys it) and one as the shell starts it, with its main token
// (the main-only routes). Between operations the things requests name are made again when a
// request removed them.
import fs from 'node:fs';
import path from 'node:path';
import type { ApiClient, ApiResponse, RequestOptions } from './client.js';
import { materializeDisk } from './disk.js';
import { fuzzOperation, Rng, type FuzzTally, type Operation, type Pool } from './fuzz.js';
import type { Json } from './json.js';
import type { FuzzPart, FuzzTools } from './parts.js';
import type { BootedServer, Start } from './server.js';
import { holderOf } from './store.js';

export const FUZZ_SEED = 1;
/** Requests per operation in each pass. */
export const FUZZ_RUNS = { development: 45, desktop: 20 } as const;

type Body = Record<string, Json> & { results?: Body[] };

async function send(client: ApiClient, request: RequestOptions): Promise<Body> {
  const res = await client.request(request);
  if (res.status >= 300)
    throw new Error(
      `fuzz setup: ${request.method} ${request.path} answered ${res.status} ${res.text().slice(0, 200)}`,
    );
  return res.body.length ? (res.json() as Body) : {};
}

/** A fixture of the engine's, else of the module that has it. */
const fixture = (fixtures: string, name: string): Buffer =>
  fs.readFileSync(
    path.join(holderOf(path.dirname(fixtures), path.join('fixtures', name)), 'fixtures', name),
  );

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function poll(client: ApiClient, url: string, until: (body: Body) => boolean): Promise<Body> {
  for (let i = 0; i < 600; i++) {
    const body = await send(client, { path: url, auth: 'org' });
    if (until(body)) return body;
    await sleep(100);
  }
  throw new Error(`fuzz setup: ${url} never finished`);
}

const SINGLE: Readonly<Record<string, string>> = {
  images: '/api/v1/images/',
  folders: '/api/v1/folders/',
  tags: '/api/v1/tags/',
  presets: '/api/v1/presets/',
  batches: '/api/v1/batches/',
  jobs: '/api/v1/jobs/',
};

/** The things requests can name: each made when it is missing. */
class Seeder {
  private count = 0;
  constructor(
    private readonly client: ApiClient,
    private readonly pool: Pool,
    private readonly fixtures: string,
    private readonly development: boolean,
    private readonly parts: readonly FuzzPart[],
  ) {}

  /** What a module's own code works with. */
  get tools(): FuzzTools {
    return {
      client: this.client,
      pool: this.pool,
      alive: (resource) => this.alive(resource),
      poll: (url, until) => poll(this.client, url, until),
      send: (request) => send(this.client, request),
      sleep,
      fixture: (name) => fixture(this.fixtures, name),
    };
  }

  private address(resource: string): string {
    const own = this.parts.find((part) => part.single[resource]);
    return own ? own.single[resource]! : SINGLE[resource]!;
  }

  private png() {
    return fs.readFileSync(path.join(this.fixtures, 'gradient.png'));
  }

  private async create(resource: string, request: RequestOptions): Promise<string> {
    const res = await this.client.request({ method: 'POST', auth: 'org', ...request });
    if (res.status >= 300)
      throw new Error(
        `fuzz setup: ${request.path} answered ${res.status} ${res.text().slice(0, 200)}`,
      );
    const body = res.json() as Body;
    const id = String(body.id);
    this.pool.ids[resource] = [id];
    return id;
  }

  private async alive(resource: string): Promise<boolean> {
    const id = this.pool.ids[resource]?.[0];
    if (!id) return false;
    const res = await this.client.request({ path: `${this.address(resource)}${id}/`, auth: 'org' });
    return res.status === 200;
  }

  /** Signs in again (resetting the account on the development launcher) and re-makes what is gone. */
  async ensure(): Promise<void> {
    const me = this.client.session
      ? await this.client.request({ path: '/api/v1/user/me/', auth: 'session' })
      : null;
    if (!this.client.session || me?.status !== 200) {
      if (this.development)
        await this.client.request({ method: 'POST', path: '/dev-test/reset-local-account/' });
      this.pool.ids = {};
      await this.client.signIn('Fuzz');
    }
    const n = ++this.count;
    if (!(await this.alive('folders')))
      await this.create('folders', { path: SINGLE.folders!, json: { name: `folder ${n}` } });
    if (!(await this.alive('tags')))
      await this.create('tags', { path: SINGLE.tags!, json: { name: `tag ${n}` } });
    if (!(await this.alive('presets')))
      await this.create('presets', { path: SINGLE.presets!, json: { name: `preset ${n}` } });
    if (!(await this.alive('images'))) {
      // Bytes after the last chunk make it another picture: a deleted one's twin would do, but a live one is skipped
      const data = Buffer.concat([this.png(), Buffer.from(`seed ${n}`)]);
      const { status, body } = await this.client.bring(`seed-${n}.png`, data);
      if (status !== 200) throw new Error(`fuzz setup: the picture answered ${status}`);
      this.pool.ids.images = [String(body.id)];
    }
    const image = this.pool.ids.images![0]!;
    if (!(await this.alive('batches'))) {
      const batch = await this.create('batches', {
        path: SINGLE.batches!,
        json: { name: `batch ${n}` },
      });
      await send(this.client, {
        method: 'POST',
        auth: 'org',
        path: `/api/v1/batches/${batch}/images/`,
        json: { image_ids: [image] },
      });
    }
    if (!(await this.alive('jobs')) || !this.pool.ids.outputs?.length) {
      const job = await this.create('jobs', {
        path: SINGLE.jobs!,
        json: {
          image_ids: [image],
          target_width: 32,
          output_format: 'png',
          quality: 90,
          name: `job ${n}`,
        },
      });
      await poll(this.client, `/api/v1/jobs/${job}/`, (b) =>
        ['completed', 'failed', 'partial', 'cancelled'].includes(String(b.status)),
      );
      const outputs = await send(this.client, {
        path: `/api/v1/images/${image}/outputs/`,
        auth: 'org',
      });
      const list = (Array.isArray(outputs) ? outputs : (outputs.results ?? [])) as Body[];
      this.pool.ids.outputs = list.map((o) => String(o.id));
      if (!this.pool.ids.outputs.length) throw new Error('fuzz setup: the job made no output');
    }
    for (const part of this.parts) await part.seed(this.tools);
  }
}

/** Paths for the routes that read or write them: all inside the run's own folders, or not absolute at all. */
function pathsIn(disk: string, dataDir: string, more: readonly string[]): string[] {
  const at = (...p: string[]) => path.join(disk, ...p);
  return [
    at('photo.png'),
    ...more.map((name) => at(name)),
    at('notes.txt'),
    at('link.png'),
    at('dir'),
    at('missing.png'),
    at('good.imageprep'),
    at('bad.imageprep'),
    at('out', 'new.imageprep'),
    at('out', 'new.txt'),
    at('nowhere', 'x.imageprep'),
    at('x'.repeat(300) + '.imageprep'),
    `${disk}/../x.imageprep`,
    `${disk}/a\u0000.imageprep`,
    path.join(dataDir, 'library'),
    path.join(dataDir, 'x.imageprep'),
    'relative.imageprep',
    // the other OS's absolute form: not absolute here (on Windows, a drive-relative name)
    process.platform === 'win32' ? 'C:x.imageprep' : 'C:\\x.imageprep',
    '',
    ' ',
  ];
}

export interface FuzzPass {
  server: BootedServer;
  start: Start;
  operations: readonly Operation[];
  seed: number;
  runs: number;
  /** What the modules bring (`partHarnesses`). */
  parts?: readonly FuzzPart[];
}

/** One pass over `operations`, added to `tally`. A server that stops answering ends the pass with a violation. */
export async function fuzzPass(pass: FuzzPass, fixtures: string, tally: FuzzTally): Promise<void> {
  const { server } = pass;
  const files = (pass.parts ?? []).flatMap((part) => part.files ?? []);
  const disk = materializeDisk(
    [
      { path: 'photo.png', fixture: 'gradient.png' },
      { path: 'notes.txt', text: 'not an image' },
      { path: 'link.png', symlink: 'photo.png' },
      { path: 'dir', dir: true },
      ...files,
      { path: 'out', dir: true },
      {
        path: 'good.imageprep',
        zip: [
          {
            name: 'manifest.json',
            text: '{"format": "imageprep-library", "schema_version": 1}',
          },
        ],
      },
      { path: 'bad.imageprep', text: 'PK not a zip' },
    ],
    (name) => fixture(fixtures, name),
    server.dataDir,
  );
  const client = server.client();
  const pool: Pool = {
    ids: {},
    names: Object.assign({}, ...(pass.parts ?? []).map((part) => part.ids)),
    paths: pathsIn(
      disk.dir,
      server.dataDir,
      files.map((file) => file.path),
    ),
  };
  const main = pass.start === 'desktop';
  const parts = pass.parts ?? [];
  // What a module's requests name is made in one pass only, the development launcher's
  const seeder = new Seeder(client, pool, fixtures, !main, main ? [] : parts);
  const rng = new Rng(pass.seed ^ (main ? 0x5a5a5a5a : 0));
  const ownRequest = async (url: string, res: ApiResponse) => {
    for (const part of parts) if (await part.after(seeder.tools, url, res)) return true;
    return false;
  };
  const after = async (request: RequestOptions, res: ApiResponse) => {
    if (request.method === 'GET' || res.status >= 300) return;
    const url = request.path.split('?')[0]!;
    const made = (): string => String((res.json() as Body).id);
    if (url === '/api/v1/jobs/' && res.status === 201)
      await client.request({ method: 'POST', auth: 'org', path: `${url}${made()}/cancel/` });
    else if (await ownRequest(url, res)) return;
    else if (
      url.startsWith('/api/v1/local/') ||
      url.includes('bulk') ||
      request.method === 'DELETE'
    )
      await seeder.ensure();
  };
  try {
    // The account routes go last: as the shell starts it nothing can reset an account a request has locked behind a password.
    const account = (op: Operation) => op.path.startsWith('/api/v1/local/');
    const ordered = pass.operations
      .map((op) => ({
        ...op,
        query: [...op.query, ...parts.flatMap((part) => part.queries?.[op.path] ?? [])],
      }))
      .sort((a, b) => Number(account(a)) - Number(account(b)));
    await seeder.ensure();
    for (const op of ordered) {
      if (!(main && account(op))) await seeder.ensure();
      // The shell's pass sends the main token to everything. The imports get it in the other too.
      const withMain =
        main ||
        op.path === '/api/v1/images/import/' ||
        parts.some((part) => part.withMain.includes(op.path));
      await fuzzOperation(rng, pool, op, { client, runs: pass.runs, main: withMain, after }, tally);
    }
    const health = await client.request({ path: '/health/' });
    if (health.status !== 200)
      tally.violations.push({
        operation: 'GET /health/',
        why: `after the pass it answers ${health.status}`,
        request: '',
      });
  } catch (error) {
    tally.violations.push({
      operation: `${pass.start} pass`,
      why: `stopped: ${(error as Error).message}`,
      request: server.log?.() ?? '',
    });
  } finally {
    disk.cleanup();
  }
}

export const operationName = (op: Operation): string => `${op.method} ${op.path}`;
