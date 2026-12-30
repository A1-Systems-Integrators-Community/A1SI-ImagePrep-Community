// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Polite HTTP for the proof library's tools: one request at a time per host, a generic User-Agent, retries with
// back-off, downloads streamed to disk and hashed on the way. The library's sources are public servers; this is the
// only code that talks to them.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { LIBRARY } from './manifest.mjs';

/**
 * Wikimedia and others ask automated clients to identify themselves with contact details. The default is generic on
 * purpose; set LIBRARY_FETCH_USER_AGENT to a string with your own contact details for a large fetch.
 */
export const USER_AGENT = process.env.LIBRARY_FETCH_USER_AGENT || 'proof-library-fetch/1.0 (public sample downloader)';

const lastRequest = new Map();
// Wikimedia limits bulk downloads of original files (a few large files in a row earned a 10 minute block), so its
// upload host gets a long gap, and a download then waits in proportion to its size (see `download`).
const MIN_GAP_MS = { 'upload.wikimedia.org': 8000, 'commons.wikimedia.org': 800 };
const MS_PER_MB = { 'upload.wikimedia.org': 5500 };

async function pace(host) {
  const gap = MIN_GAP_MS[host] ?? 250;
  const wait = (lastRequest.get(host) ?? 0) + gap - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequest.set(host, Date.now());
}

async function request(url, init = {}, tries = 5) {
  const host = new URL(url).host;
  let lastError;
  for (let attempt = 1; attempt <= tries; attempt++) {
    await pace(host);
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        ...init,
        headers: { 'User-Agent': USER_AGENT, ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(init.timeoutMs ?? 120_000),
      });
      if (res.status === 429 || res.status >= 500) {
        // Retry-After is seconds or an HTTP date. The unread body is dropped so the connection is freed.
        const header = res.headers.get('retry-after') ?? '';
        const seconds = /^\d+$/.test(header) ? Number(header) : Number.isNaN(Date.parse(header)) ? 0 : Math.max(0, (Date.parse(header) - Date.now()) / 1000);
        await res.body?.cancel().catch(() => undefined);
        lastError = Object.assign(new Error(`${res.status} ${url}`), res.status === 429 ? { code: 'RATE_LIMITED' } : {});
        await new Promise((r) => setTimeout(r, (seconds > 0 ? seconds : 5 * attempt) * 1000));
        continue;
      }
      return res;
    } catch (error) {
      lastError = error;
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
  throw lastError ?? new Error(`request failed: ${url}`);
}

// The same folder as manifest.mjs's LIBRARY (a path from a file URL by `.pathname` is wrong with a space or a non-ASCII character).
const CACHE_DIR = path.join(LIBRARY, '.api-cache');

/**
 * GET and parse JSON. Answers from the on-disk cache (library/.api-cache) when the same URL was asked before, so a
 * curation run can be repeated or resumed without asking the public API again; `fresh` skips the cache.
 */
export async function getJson(url, { fresh = false } = {}) {
  const key = createHash('sha256').update(url).digest('hex');
  const file = path.join(CACHE_DIR, `${key}.json`);
  if (!fresh && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const res = await request(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const json = await res.json();
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(json));
  return json;
}

/** The status, size and type a server declares for `url`, without downloading it. */
export async function head(url) {
  const res = await request(url, { method: 'HEAD' });
  return { status: res.status, bytes: Number(res.headers.get('content-length')) || null, type: res.headers.get('content-type') ?? '', url: res.url };
}

export async function getText(url) {
  const res = await request(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

/**
 * Downloads `url` to `file` (via a .part file renamed on success) and returns { bytes, sha256 }. A `maxBytes` the
 * server's Content-Length already exceeds refuses before a byte is written.
 */
export async function download(url, file, { maxBytes = 600 * 1024 * 1024 } = {}) {
  const res = await request(url, { timeoutMs: 30 * 60_000 });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status}): ${url}`);
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error(`${declared} bytes is over the ${maxBytes} limit: ${url}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.part`;
  const hash = createHash('sha256');
  let bytes = 0;
  const counted = async function* (source) {
    for await (const chunk of source) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error(`the download is larger than ${maxBytes} bytes: ${url}`);
      hash.update(chunk);
      yield chunk;
    }
  };
  try {
    await pipeline(Readable.fromWeb(res.body), counted, fs.createWriteStream(part));
  } catch (error) {
    fs.rmSync(part, { force: true });
    throw error;
  }
  fs.renameSync(part, file);
  const host = new URL(url).host;
  if (MS_PER_MB[host]) lastRequest.set(host, Date.now() + (bytes / 1e6) * MS_PER_MB[host]);
  return { bytes, sha256: hash.digest('hex') };
}

export const sha256File = (file) => {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      hash.update(buffer.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
};
