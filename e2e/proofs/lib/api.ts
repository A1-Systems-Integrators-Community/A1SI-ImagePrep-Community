// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The engine's API from Node, straight to the engine's port (no frontend): the launch token on every request, the
 * local account's session, the organization. Node's `fetch` records nothing, so the token never reaches a report.
 * Everything a proof does to the app goes through this one client.
 */
import { createHmac, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { ENGINE_PORT, TOKEN_FILE } from './env';

const LAUNCH = 'X-ImagePrep-Launch-Token';
const MAIN = 'X-ImagePrep-Main-Token';
export const BASE = `http://127.0.0.1:${ENGINE_PORT}`;

export type Json = Record<string, unknown>;
export interface ApiImage {
  id: string;
  filename: string;
  width: number | null;
  height: number | null;
  file_size: number;
  content_type: string;
  ai_detection_score: number | null;
  ai_detection_engine: string;
  ai_score_updated_at: string | null;
  ai_score_details: { key: string; label: string; score: number; weight: number }[] | null;
  exif_data: Json | null;
  outputs_count: number;
  thumbnails?: Record<string, string | null>;
}
export interface ApiOutput {
  id: string;
  job: string | null;
  source: string;
  format: string;
  width: number;
  height: number;
  file_size: number;
  quality: number | null;
  preset_label: string;
  ai_detection_score: number | null;
  ai_score_details: { key: string; label: string; score: number; weight: number }[] | null;
  exif_data: Json | null;
  quality_metrics: Json | null;
}
export interface ApiJob {
  id: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | 'partial';
  total_images: number;
  completed_images: number;
  failed_images: number;
  progress_percent: number;
  stage: string;
  error_summary: { image_id?: string; error?: string }[] | null;
  options_snapshot: Json;
  started_at: string | null;
  completed_at: string | null;
}
export interface Reply<T = unknown> {
  status: number;
  body: T;
  ms: number;
}

/** What became of an imported file: the image, or the code it was refused with. */
export interface Taken {
  image?: ApiImage;
  /** Empty when it was taken in. */
  code: string;
  /** True when these bytes were in the folder already, and `image` is the one that was there. */
  present: boolean;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, { timeoutMs = 120_000, intervalMs = 400 } = {}): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}`);
    await sleep(intervalMs);
  }
}

/** Runs `use` on a file of exactly this name, in a folder of its own that is removed afterwards. */
export async function withFile<T>(bytes: Buffer, filename: string, use: (file: string) => Promise<T>): Promise<T> {
  // A name that is a path here (a backslash on Windows) would be written somewhere else.
  if (path.basename(filename) !== filename) throw Object.assign(new Error('not a file name on this system'), { code: 'EINVAL' });
  const folder = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'imageprep-proof-'));
  try {
    const file = path.join(folder, filename);
    fs.writeFileSync(file, bytes);
    return await use(file);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

export class Api {
  session = '';
  org = '';

  private token(): string {
    const value = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (!value) throw new Error(`no launch token in ${TOKEN_FILE}: run make desktop-token`);
    return value;
  }

  async raw(pathname: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set(LAUNCH, this.token());
    if (this.session) headers.set('Authorization', `Bearer ${this.session}`);
    if (this.org) headers.set('X-Organization-Id', this.org);
    let body = init.body;
    if (init.json !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(init.json);
    }
    const method = (init.method ?? 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method)) headers.set('Connection', 'close');
    // A keep-alive connection the engine reset at the moment a request was sent on it ends in "fetch failed ... ECONNRESET" (seen on
    // Windows, under load). A request that changes nothing is sent again, twice at most; one that changes something (an import, a job)
    // is never sent twice, so it gets a connection of its own and cannot meet a stale one. Any other failure is reported with the
    // cause's code, so it names what happened instead of "fetch failed".
    for (let attempt = 1; ; attempt++) {
      try {
        return await fetch(`${BASE}${pathname}`, { ...init, headers, body, redirect: 'error' });
      } catch (error) {
        const cause = (error as { cause?: { code?: string; message?: string } }).cause;
        const code = cause?.code ?? cause?.message ?? (error as Error).message;
        const dropped = ['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE'].includes(cause?.code ?? '');
        if (dropped && ['GET', 'HEAD'].includes(method) && attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
          continue;
        }
        throw new Error(`${method} ${pathname}: the request failed (${code})`, { cause: error });
      }
    }
  }

  async call<T = Json>(pathname: string, init: RequestInit & { json?: unknown } = {}): Promise<Reply<T>> {
    const started = Date.now();
    const res = await this.raw(pathname, init);
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // not JSON: the text stays
    }
    return { status: res.status, body: body as T, ms: Date.now() - started };
  }

  /** Makes the account (no password) on a fresh data folder, or unlocks the one there, and finds the organization. */
  async signIn(): Promise<void> {
    const status = await this.call<{ exists?: boolean }>('/api/v1/local/status/');
    const reply = status.body.exists
      ? await this.call<{ session: { token: string } }>('/api/v1/local/unlock/', { method: 'POST', json: {} })
      : await this.call<{ session: { token: string } }>('/api/v1/local/setup/', { method: 'POST', json: { password_protected: false, name: 'Proof Run' } });
    if (![200, 201].includes(reply.status)) throw new Error(`sign-in failed (${reply.status}): ${JSON.stringify(reply.body)}`);
    this.session = reply.body.session.token;
    const me = await this.call<{ memberships: { organization: { id: number | string } }[] }>('/api/v1/user/me/');
    this.org = String(me.body.memberships[0]!.organization.id);
  }

  // -- images ------------------------------------------------------------------------------------------------------

  /**
   * A request only the shell's main process may make (import by path): with the development launcher's main token, derived
   * from the launch token as `engine/packages/sidecar/src/dev/launcher.ts` (`developmentMainToken`) does.
   */
  asMain<T = Json>(pathname: string, json: Json): Promise<Reply<T>> {
    const token = createHmac('sha256', this.token()).update('imageprep development main token').digest('base64url');
    return this.call(pathname, { method: 'POST', json, headers: { [MAIN]: token } });
  }

  /**
   * Imports one file by its path, as the app does. A file whose bytes are in the target folder already is not imported
   * again: the image there is the answer, with `present`. `apart` imports into a new folder, so the image is always a new
   * one that the proof may delete.
   */
  async importFile(file: string, { folderId, apart = false }: { folderId?: string; apart?: boolean } = {}): Promise<Taken> {
    const folder = apart ? await this.createFolder(`apart ${randomUUID()}`) : folderId;
    const reply = await this.asMain<{ results?: { status: string; code?: string; id?: string }[]; code?: string; detail?: string }>('/api/v1/images/import/', { paths: [file], ...(folder ? { folder_id: folder } : {}) });
    const one = reply.body.results?.[0];
    if (reply.status !== 200 || !one) throw new Error(`import: ${reply.status} ${JSON.stringify(reply.body).slice(0, 200)}`);
    if (!one.id) return { code: one.code ?? '', present: false };
    const image = await this.image(one.id);
    if (image.status !== 200) throw new Error(`the imported image ${one.id} cannot be read: ${image.status}`);
    return { code: '', present: one.status === 'present', image: image.body };
  }

  /** Imports bytes the proof made itself (a low-resolution copy, a crafted file) from a file of that name. */
  async importBytes(bytes: Buffer, filename: string, options: { folderId?: string; apart?: boolean } = {}): Promise<Taken> {
    return withFile(bytes, filename, (file) => this.importFile(file, options));
  }

  /**
   * One GET to the engine's port with exactly the headers asked for, over `node:http` (`fetch` replaces a `Host` header and
   * a Playwright request API would record the token). For the launch gate's own proofs. `token: true` sends the real launch
   * token; it is never returned, and `leaked` says whether the answer contains it.
   */
  gateProbe(pathname: string, opts: { host?: string; origin?: string; token?: boolean | string } = {}): Promise<{ status: number; body: string; leaked: boolean }> {
    const headers: Record<string, string> = {};
    if (opts.host) headers.Host = opts.host;
    if (opts.origin) headers.Origin = opts.origin;
    const real = opts.token === true ? this.token() : '';
    if (opts.token === true) headers[LAUNCH] = real;
    else if (typeof opts.token === 'string') headers[LAUNCH] = opts.token;
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: ENGINE_PORT, path: pathname, method: 'GET', headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 0, body, leaked: real !== '' && body.includes(real) });
        });
      });
      req.on('error', reject);
      req.end();
    });
  }

  image(id: string): Promise<Reply<ApiImage>> {
    return this.call(`/api/v1/images/${id}/`);
  }

  /**
   * Waits until the import's background tasks are done: thumbnails (the size becomes known) and, unless `scored` is false,
   * the AI score. With `soft`, a task that never finishes (it failed in the engine) is not an error: the image as it stands is
   * returned, and the caller records the finding.
   */
  async settled(id: string, { timeoutMs = 180_000, soft = false, scored = true }: { timeoutMs?: number; soft?: boolean; scored?: boolean } = {}): Promise<ApiImage> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const { body } = await this.image(id);
      if (body.width !== null && (!scored || body.ai_detection_score !== null)) return body;
      if (Date.now() > deadline) {
        if (soft) return body;
        throw new Error(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for image ${id} to be scored and thumbnailed`);
      }
      await sleep(400);
    }
  }

  async deleteImage(id: string): Promise<number> {
    return (await this.call(`/api/v1/images/${id}/`, { method: 'DELETE' })).status;
  }

  async download(pathname: string): Promise<{ status: number; bytes: Buffer; type: string; disposition: string }> {
    const res = await this.raw(pathname);
    return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') ?? '', disposition: res.headers.get('content-disposition') ?? '' };
  }

  originalFile(id: string): Promise<{ status: number; bytes: Buffer; type: string; disposition: string }> {
    return this.download(`/api/v1/images/${id}/download/`);
  }

  async outputsOf(imageId: string, jobId?: string): Promise<ApiOutput[]> {
    const { body } = await this.call<ApiOutput[] | { results: ApiOutput[] }>(`/api/v1/images/${imageId}/outputs/`);
    const list = Array.isArray(body) ? body : (body.results ?? []);
    return jobId ? list.filter((o) => o.job === jobId) : list;
  }

  outputFile(imageId: string, outputId: string): Promise<{ status: number; bytes: Buffer; type: string; disposition: string }> {
    return this.download(`/api/v1/images/${imageId}/outputs/${outputId}/file/`);
  }

  history(imageId: string): Promise<Reply<unknown>> {
    return this.call(`/api/v1/images/${imageId}/history/`);
  }

  async scoreNow(imageId: string): Promise<Reply<Json>> {
    return this.call(`/api/v1/images/${imageId}/score/`, { method: 'POST' });
  }

  // -- batches and jobs -----------------------------------------------------------------------------------------------

  async createBatch(name: string): Promise<string> {
    const r = await this.call<{ id: string }>('/api/v1/batches/', { method: 'POST', json: { name } });
    if (r.status !== 201) throw new Error(`create batch: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.id;
  }

  async addToBatch(batchId: string, imageIds: string[]): Promise<Reply<{ added: number } & Json>> {
    // The API takes a few hundred a time (a body is at most 2.5 MB); the proofs add in chunks of 100.
    let added = 0;
    let last: Reply<{ added: number } & Json> | null = null;
    for (let i = 0; i < imageIds.length; i += 100) {
      last = await this.call(`/api/v1/batches/${batchId}/images/`, { method: 'POST', json: { image_ids: imageIds.slice(i, i + 100) } });
      added += last.body.added ?? 0;
    }
    return { ...(last as Reply<{ added: number } & Json>), body: { ...(last?.body as { added: number }), added } };
  }

  async createJob(options: Json & { image_ids?: string[]; batch_id?: string; preset_id?: string }): Promise<Reply<ApiJob & Json>> {
    // An inline job (no preset) must name its output format and quality: a proof that does not care gets JPEG at 90.
    const body = options.preset_id ? options : { output_format: 'jpeg', quality: 90, ...options };
    return this.call('/api/v1/jobs/', { method: 'POST', json: body });
  }

  /** Creates a job and returns it; a refusal throws with the API's answer (an inline job needs `output_format` and `quality`). */
  async startJob(options: Json & { image_ids?: string[]; batch_id?: string; preset_id?: string }): Promise<ApiJob & Json> {
    const reply = await this.createJob(options);
    if (reply.status !== 201) throw new Error(`the job was refused (${reply.status}): ${JSON.stringify(reply.body).slice(0, 300)}`);
    return reply.body;
  }

  job(id: string): Promise<Reply<ApiJob>> {
    return this.call(`/api/v1/jobs/${id}/`);
  }

  async waitJob(id: string, { timeoutMs = 900_000, onProgress }: { timeoutMs?: number; onProgress?: (job: ApiJob) => void } = {}): Promise<ApiJob> {
    return waitFor(`job ${id}`, async () => {
      const { body } = await this.job(id);
      onProgress?.(body);
      return ['completed', 'failed', 'cancelled', 'partial'].includes(body.status) ? body : null;
    }, { timeoutMs, intervalMs: 500 });
  }

  cancelJob(id: string): Promise<Reply<Json>> {
    return this.call(`/api/v1/jobs/${id}/cancel/`, { method: 'POST' });
  }

  async presets(category = 'all'): Promise<{ id: string; name: string; is_system?: boolean; [k: string]: unknown }[]> {
    const { body } = await this.call<unknown[] | { results: unknown[] }>(`/api/v1/presets/?category=${category}`);
    return (Array.isArray(body) ? body : ((body as { results: unknown[] }).results ?? [])) as { id: string; name: string }[];
  }

  async platformPresets(): Promise<{ preset_id: string; name: string; platform?: string; category?: string; width?: number | null; height?: number | null; [k: string]: unknown }[]> {
    const { body } = await this.call<unknown[] | { results: unknown[] }>('/api/v1/platform-presets/');
    return (Array.isArray(body) ? body : ((body as { results: unknown[] }).results ?? [])) as { preset_id: string; name: string }[];
  }

  batchZip(batchId: string, platform?: string): Promise<{ status: number; bytes: Buffer; type: string; disposition: string }> {
    return this.download(`/api/v1/batches/${batchId}/download/${platform ? `${platform}/` : ''}`);
  }

  jobZip(jobId: string): Promise<{ status: number; bytes: Buffer; type: string; disposition: string }> {
    return this.download(`/api/v1/jobs/${jobId}/download/`);
  }

  // -- folders and tags --------------------------------------------------------------------------------------------

  async createFolder(name: string, parent?: string): Promise<string> {
    const r = await this.call<{ id: string }>('/api/v1/folders/', { method: 'POST', json: { name, ...(parent ? { parent } : {}) } });
    if (r.status !== 201) throw new Error(`create folder: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.id;
  }

  async createTag(name: string, color = '#3B82F6'): Promise<number> {
    const r = await this.call<{ id: number | string }>('/api/v1/tags/', { method: 'POST', json: { name, color } });
    if (r.status !== 201) throw new Error(`create tag: ${r.status} ${JSON.stringify(r.body)}`);
    return Number(r.body.id);
  }
}
