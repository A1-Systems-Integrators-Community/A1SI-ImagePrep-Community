// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// An HTTP client for the engine under test: `node:http`, so the Host and Origin headers can be
// set (the launch gate checks both), the launch token and the session on the requests that take them, and nothing
// followed or retried.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Json } from './json.js';

export const LAUNCH_HEADER = 'X-ImagePrep-Launch-Token';
export const MAIN_HEADER = 'X-ImagePrep-Main-Token';

/** none: no credentials; launch: the launch token; session: + the bearer session; org: + X-Organization-Id; main: the main
 *  token, with the session and the organization once signed in (the main-only routes need all of them). */
export type Auth = 'none' | 'launch' | 'session' | 'org' | 'main';

export interface RequestOptions {
  method?: string;
  path: string;
  auth?: Auth;
  headers?: Record<string, string>;
  json?: Json;
  body?: Uint8Array;
  contentType?: string;
}

export interface ApiResponse {
  status: number;
  /** Lower-case names; repeated headers joined by `, `. */
  headers: Record<string, string>;
  body: Buffer;
  text(): string;
  json(): Json;
}

export interface ClientOptions {
  /** The engine's address; with `socketPath`, only the `Host` and what its links start with. */
  baseUrl: string;
  /** The shell's socket or pipe, for an engine that listens on no port. */
  socketPath?: string;
  launchToken: string;
  mainToken?: string;
  /** Per-request time limit (ms). */
  timeoutMs?: number;
}

export class ApiClient {
  readonly baseUrl: string;
  session: string | null = null;
  org: string | null = null;
  private readonly launchToken: string;
  private readonly socketPath: string | undefined;
  private readonly mainToken: string | undefined;
  private readonly timeoutMs: number;

  constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.launchToken = options.launchToken;
    this.socketPath = options.socketPath;
    this.mainToken = options.mainToken;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  headersFor(auth: Auth): Record<string, string> {
    const headers: Record<string, string> = {};
    if (auth === 'none') return headers;
    headers[LAUNCH_HEADER] = this.launchToken;
    if (auth === 'main') {
      if (!this.mainToken) throw new Error('this client has no main token');
      headers[MAIN_HEADER] = this.mainToken;
      if (this.session) headers.Authorization = `Bearer ${this.session}`;
      if (this.org) headers['X-Organization-Id'] = this.org;
    }
    if (auth === 'session' || auth === 'org') {
      if (!this.session) throw new Error('not signed in: call signIn() first');
      headers.Authorization = `Bearer ${this.session}`;
    }
    if (auth === 'org') {
      if (!this.org) throw new Error('no organization: call signIn() first');
      headers['X-Organization-Id'] = this.org;
    }
    return headers;
  }

  request(options: RequestOptions): Promise<ApiResponse> {
    const url = new URL(this.baseUrl + options.path);
    const headers: Record<string, string> = { ...this.headersFor(options.auth ?? 'launch') };
    let body: Uint8Array | undefined = options.body;
    let contentType = options.contentType;
    if (options.json !== undefined) {
      body = Buffer.from(JSON.stringify(options.json));
      contentType = 'application/json';
    }
    if (contentType) headers['Content-Type'] = contentType;
    if (body) headers['Content-Length'] = String(body.length);
    Object.assign(headers, options.headers);
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          ...(this.socketPath
            ? { socketPath: this.socketPath, host: url.hostname }
            : { hostname: url.hostname, port: url.port }),
          path: url.pathname + url.search,
          method: options.method ?? 'GET',
          headers,
          timeout: this.timeoutMs,
        },
        (res) => {
          const parts: Buffer[] = [];
          res.on('data', (c: Buffer) => parts.push(c));
          res.on('error', reject);
          res.on('end', () => {
            const out: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers))
              out[k] = Array.isArray(v) ? v.join(', ') : String(v);
            const buf = Buffer.concat(parts);
            resolve({
              status: res.statusCode ?? 0,
              headers: out,
              body: buf,
              text: () => buf.toString('utf8'),
              json: () => JSON.parse(buf.toString('utf8')) as Json,
            });
          });
        },
      );
      req.on('timeout', () =>
        req.destroy(new Error(`timeout after ${this.timeoutMs} ms: ${options.path}`)),
      );
      req.on('error', (error: NodeJS.ErrnoException) => {
        // A server that answers an oversize body and closes before reading it can reset the connection before the
        // answer arrives. That is a result worth recording (status 0), not a harness failure; a small request never is.
        const refusedBody =
          (body?.length ?? 0) > 1_000_000 && ['ECONNRESET', 'EPIPE'].includes(error.code ?? '');
        if (refusedBody)
          resolve({
            status: 0,
            headers: {},
            body: Buffer.alloc(0),
            text: () => '',
            json: () => null,
          });
        else reject(error);
      });
      req.end(body);
    });
  }

  /**
   * Brings a picture into the library as the shell does: written to a folder of its own, imported by its path. It answers
   * the picture's JSON with 200, or `{code}` with 400 when it is refused.
   */
  async bring(
    name: string,
    data: Uint8Array,
    fields: Record<string, Json> = {},
  ): Promise<{ status: number; body: Record<string, Json> }> {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-bring-'));
    try {
      const file = path.join(folder, name);
      fs.writeFileSync(file, data);
      const res = await this.request({
        method: 'POST',
        path: '/api/v1/images/import/',
        auth: 'main',
        json: { paths: [file], ...fields },
      });
      const body = res.json() as Record<string, Json>;
      if (res.status !== 200) return { status: res.status, body };
      const result = (body.results as Record<string, Json>[])[0]!;
      if (result.status !== 'ok') return { status: 400, body: result };
      const image = await this.request({
        path: `/api/v1/images/${String(result.id)}/`,
        auth: 'org',
      });
      return { status: image.status, body: image.json() as Record<string, Json> };
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  /**
   * Sign in to the local account: set it up (no password) when there is none, else unlock; then read the account's
   * first organization. Returns the session token.
   */
  async signIn(name = 'Test'): Promise<string> {
    const status = (await this.request({ path: '/api/v1/local/status/' })).json() as {
      exists?: boolean;
    };
    const res = status.exists
      ? await this.request({ method: 'POST', path: '/api/v1/local/unlock/', json: {} })
      : await this.request({
          method: 'POST',
          path: '/api/v1/local/setup/',
          json: { password_protected: false, name },
        });
    const token = ((res.json() as { session?: { token?: string } }).session ?? {}).token;
    if (!token) throw new Error(`sign-in failed: ${res.status} ${res.text().slice(0, 200)}`);
    this.session = token;
    const me = (await this.request({ path: '/api/v1/user/me/', auth: 'session' })).json() as {
      memberships?: { organization: { id: number | string } }[];
    };
    const first = me.memberships?.[0];
    if (!first) throw new Error('the account has no organization');
    this.org = String(first.organization.id);
    return token;
  }
}
