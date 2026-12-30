// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Model custody: the bounded, pinned download, the conversion's pin, the atomic write, and the
// CLI's exit codes. The network is a stand-in `fetch`; the pinned real model is `reference.test.ts`'s.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECKPOINT_BYTES,
  CHECKPOINT_SHA256,
  CHECKPOINT_URL,
  MODEL_FILE,
  MODEL_SHA256,
  ModelError,
  convertCheckpoint,
  downloadCheckpoint,
  ensureModel,
  isPinnedModel,
  sha256,
} from '../src/model.js';
import { main } from '../src/model-cli.js';
import { TINY, fixtures, realModelFile, tinyModel } from './helpers.js';

const pth = new Uint8Array(readFileSync(path.join(fixtures, 'tiny.pth')));
const pthSha = sha256(pth);
const tiny = tinyModel();
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-model-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A `fetch` answering with `body` in chunks; `redirects` are the hops (status, Location) answered first. */
function serve(
  body: Uint8Array,
  options: {
    status?: number;
    length?: string | null;
    chunk?: number;
    fail?: boolean;
    redirects?: Array<[number, string | null]>;
    requested?: string[];
  } = {},
): typeof fetch {
  const hops = [...(options.redirects ?? [])];
  return (async (url: string, init?: RequestInit) => {
    options.requested?.push(url);
    expect(init?.redirect).toBe('manual');
    if (options.fail) throw new TypeError('fetch failed');
    const hop = hops.shift();
    if (hop) {
      const headers = new Headers();
      if (hop[1] !== null) headers.set('location', hop[1]);
      return new Response(null, { status: hop[0], headers });
    }
    const chunk = options.chunk ?? 4096;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < body.length; i += chunk) c.enqueue(body.subarray(i, i + chunk));
        c.close();
      },
    });
    const headers = new Headers();
    const length = options.length === undefined ? String(body.length) : options.length;
    if (length !== null) headers.set('content-length', length);
    return new Response(stream, { status: options.status ?? 200, headers });
  }) as unknown as typeof fetch;
}

const pinned = { sha256: pthSha, bytes: pth.length };

describe('the pins', () => {
  it('are the published checkpoint and what the converter makes of it', () => {
    expect(CHECKPOINT_URL).toBe(
      'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth',
    );
    expect(CHECKPOINT_SHA256).toBe(
      '4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1',
    );
    expect(CHECKPOINT_BYTES).toBe(67_040_989);
    // the converter's output on this OS is the pinned model: the same bytes everywhere
    expect(isPinnedModel(realModelFile())).toBe(true);
    expect(MODEL_FILE).toBe('realesrgan-x4plus.onnx');
  });
});

describe('downloadCheckpoint', () => {
  it('takes the pinned bytes', async () => {
    const got = await downloadCheckpoint({ ...pinned, url: 'https://x.test/a', fetch: serve(pth) });
    expect(sha256(got)).toBe(pthSha);
    const unsized = await downloadCheckpoint({
      ...pinned,
      url: 'https://x.test/a',
      fetch: serve(pth, { length: null }),
    });
    expect(unsized).toHaveLength(pth.length);
  });

  it.each([
    ['an address that is not HTTPS', { url: 'http://x.test/a' }, {}, /not HTTPS/],
    [
      'a redirect with no Location',
      {},
      { redirects: [[302, null]] as Array<[number, string | null]> },
      /too many redirects/,
    ],
    ['a status other than 200', {}, { status: 404 }, /HTTP 404/],
    [
      'a declared length past the pin',
      {},
      { length: String(pth.length + 1) },
      /more than the pinned/,
    ],
    ['a network error', {}, { fail: true }, /fetch failed/],
  ])('refuses %s as download_failed', async (_n, opts, served, message) => {
    const err = await downloadCheckpoint({
      ...pinned,
      url: 'https://x.test/a',
      ...opts,
      fetch: serve(pth, served),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelError);
    expect((err as ModelError).code).toBe('download_failed');
    expect((err as Error).message).toMatch(message);
  });

  it('follows redirects by hand, each hop HTTPS, and makes no request to one that is not', async () => {
    const requested: string[] = [];
    const redirects: Array<[number, string | null]> = [
      [302, 'https://objects.test/blob?x=1'],
      [307, '/other'],
    ];
    const got = await downloadCheckpoint({
      ...pinned,
      url: 'https://x.test/a',
      fetch: serve(pth, { redirects, requested }),
    });
    expect(sha256(got)).toBe(pthSha);
    expect(requested).toEqual([
      'https://x.test/a',
      'https://objects.test/blob?x=1',
      'https://objects.test/other',
    ]);

    const toHttp: string[] = [];
    await expect(
      downloadCheckpoint({
        ...pinned,
        url: 'https://x.test/a',
        fetch: serve(pth, { redirects: [[301, 'http://elsewhere.test/a']], requested: toHttp }),
      }),
    ).rejects.toThrow(/redirected off HTTPS/);
    expect(toHttp).toEqual(['https://x.test/a']); // the http hop was never requested

    const endless = Array.from({ length: 9 }, (): [number, string] => [302, 'https://x.test/a']);
    await expect(
      downloadCheckpoint({
        ...pinned,
        url: 'https://x.test/a',
        fetch: serve(pth, { redirects: endless }),
      }),
    ).rejects.toThrow(/too many redirects/);
  });

  it('a body that ends early on a clean close is a failed download, not other bytes', async () => {
    const err = await downloadCheckpoint({
      ...pinned,
      url: 'https://x.test/a',
      fetch: serve(pth.subarray(0, 100)),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelError);
    expect((err as ModelError).code).toBe('download_failed');
    expect((err as Error).message).toMatch(/ended after 100 of/);
  });

  it('cuts off a body that grows past the pinned size, whatever it declared', async () => {
    const longer = new Uint8Array(pth.length + 10);
    await expect(
      downloadCheckpoint({
        ...pinned,
        url: 'https://x.test/a',
        fetch: serve(longer, { length: null }),
      }),
    ).rejects.toThrow(/more than the pinned/);
  });

  it('refuses other bytes of the right size as checksum_mismatch', async () => {
    const other = pth.slice();
    other[100] = other[100]! ^ 1;
    const err = await downloadCheckpoint({
      ...pinned,
      url: 'https://x.test/a',
      fetch: serve(other),
    }).catch((e: unknown) => e);
    expect((err as ModelError).code).toBe('checksum_mismatch');
  });

  it('gives up after its time limit', async () => {
    const stalled = (async (_u: string, init: RequestInit) =>
      new Promise((_resolve, reject) =>
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
      )) as unknown as typeof fetch;
    await expect(
      downloadCheckpoint({ ...pinned, url: 'https://x.test/a', timeoutMs: 50, fetch: stalled }),
    ).rejects.toThrow(/download failed/);
  });
});

describe('convert and ensure', () => {
  it('refuses a conversion that is not the pinned model', () => {
    expect(sha256(convertCheckpoint(pth, tiny.sha256, TINY))).toBe(tiny.sha256);
    expect(() => convertCheckpoint(pth, MODEL_SHA256, TINY)).toThrow(
      /converted model does not match/,
    );
  });

  it('builds from a local checkpoint, then finds it present; a changed file is built again', async () => {
    const local = path.join(dir, 'local.pth');
    writeFileSync(local, pth);
    const options = {
      ...pinned,
      modelSha256: tiny.sha256,
      modelBytes: tiny.bytes.length,
      shape: TINY,
    };
    const noNetwork = vi.fn(serve(pth, { fail: true }));
    expect(await ensureModel(dir, { ...options, checkpointFile: local, fetch: noNetwork })).toEqual(
      {
        file: path.join(dir, MODEL_FILE),
        status: 'built',
      },
    );
    expect(noNetwork).not.toHaveBeenCalled();
    expect(sha256(readFileSync(path.join(dir, MODEL_FILE)))).toBe(tiny.sha256);
    expect((await ensureModel(dir, options)).status).toBe('present');
    writeFileSync(path.join(dir, MODEL_FILE), 'tampered');
    expect(isPinnedModel(path.join(dir, MODEL_FILE), tiny.sha256, 8)).toBe(false);
    const fetched = await ensureModel(dir, {
      ...options,
      url: 'https://x.test/a',
      fetch: serve(pth),
    });
    expect(fetched.status).toBe('built');
    expect(readdirSync(dir).sort()).toEqual(['local.pth', MODEL_FILE]); // no temporary file left
  });

  it('writes through a temporary name no earlier run can have left behind', async () => {
    const options = {
      ...pinned,
      modelSha256: tiny.sha256,
      modelBytes: tiny.bytes.length,
      shape: TINY,
    };
    const leftover = path.join(dir, `${MODEL_FILE}.${process.pid}.tmp`); // what a crashed run's name was
    writeFileSync(leftover, 'half a model');
    const result = await ensureModel(dir, {
      ...options,
      url: 'https://x.test/a',
      fetch: serve(pth),
    });
    expect(result.status).toBe('built');
    expect(readFileSync(leftover, 'utf8')).toBe('half a model');
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([path.basename(leftover)]);
  });

  it('downloads when the local checkpoint is missing or not the pinned one', async () => {
    const options = {
      ...pinned,
      modelSha256: tiny.sha256,
      modelBytes: tiny.bytes.length,
      shape: TINY,
    };
    const wrong = path.join(dir, 'wrong.pth');
    writeFileSync(wrong, 'not it');
    for (const checkpointFile of [wrong, path.join(dir, 'absent.pth')]) {
      rmSync(path.join(dir, MODEL_FILE), { force: true });
      const fetch = vi.fn(serve(pth));
      await ensureModel(dir, { ...options, checkpointFile, url: 'https://x.test/a', fetch });
      expect(fetch).toHaveBeenCalledOnce();
    }
  });

  it('cleans up the temporary file when the rename fails', async () => {
    const target = path.join(dir, MODEL_FILE);
    // a non-empty folder where the model goes: the rename over it fails
    rmSync(target, { force: true });
    writeFileSync(path.join(dir, 'x'), '');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(target);
    writeFileSync(path.join(target, 'inside'), '');
    const options = {
      ...pinned,
      modelSha256: tiny.sha256,
      modelBytes: tiny.bytes.length,
      shape: TINY,
    };
    await expect(
      ensureModel(dir, { ...options, url: 'https://x.test/a', fetch: serve(pth) }),
    ).rejects.toThrow();
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});

describe('the CLI', () => {
  const quiet = () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    return { out, err, restore: () => (out.mockRestore(), err.mockRestore()) };
  };

  it('builds into models/ of the repository by default, and takes --out and --checkpoint', async () => {
    const io = quiet();
    const calls: Array<[string, unknown]> = [];
    const ensure = (async (out: string, o: unknown) => {
      calls.push([out, o]);
      return { file: path.join(out, MODEL_FILE), status: 'built' as const };
    }) as typeof ensureModel;
    expect(await main([], dir, ensure)).toBe(0);
    expect(calls[0]).toEqual([
      path.join(dir, 'models'),
      { checkpointFile: path.join(dir, 'models', 'RealESRGAN_x4plus.pth') },
    ]);
    expect(
      await main(
        ['--out', path.join(dir, 'o'), '--checkpoint', path.join(dir, 'c.pth')],
        dir,
        ensure,
      ),
    ).toBe(0);
    expect(calls[1]).toEqual([path.join(dir, 'o'), { checkpointFile: path.join(dir, 'c.pth') }]);
    expect(io.out.mock.calls.map((c) => c[0])).toEqual([
      `Built: ${path.join(dir, 'models', MODEL_FILE)}\n`,
      `Built: ${path.join(dir, 'o', MODEL_FILE)}\n`,
    ]);
    io.restore();
  });

  it('warns and goes on when the download fails, fails on a mismatch, and refuses bad arguments', async () => {
    const io = quiet();
    const failing = (error: Error) =>
      (async () => Promise.reject(error)) as unknown as typeof ensureModel;
    expect(
      await main(
        [],
        dir,
        failing(new ModelError('download_failed', 'the model download failed: x')),
      ),
    ).toBe(0);
    expect(await main([], dir, failing(new ModelError('checksum_mismatch', 'no')))).toBe(1);
    expect(await main(['--what'], dir)).toBe(64);
    expect(await main(['--out'], dir)).toBe(64);
    expect(io.err.mock.calls.map((c) => c[0])).toEqual([
      'WARNING: the model download failed: x; upscaling will use Lanczos\n',
      'ERROR: no\n',
      'usage: upscale-model.mjs [--out <dir>] [--checkpoint <file>]\n',
      'usage: upscale-model.mjs [--out <dir>] [--checkpoint <file>]\n',
    ]);
    io.restore();
  });
});
