// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  admitDimensions,
  admitFileSize,
  admitMemory,
  builtinWorkerEntry,
  CodedError,
  createRunIn,
  DEFAULT_IMAGE_LIMITS,
  estimatePeakBytes,
  HeaderError,
  makeWorkDir,
  parseHandler,
  probeFile,
  probeHeader,
  ProcError,
  withSource,
  bufferSource,
  MAX_READ,
  probeSource,
  resolveInside,
  stageInput,
  realPath,
  Refusal,
  removeWorkDir,
  runWorker,
  sweepWorkDirs,
  withWorkDir,
} from '../src/index.js';
import { decodeWorker, ProtocolError } from '../src/protocol.js';
import { bundles, removeBundles, type Bundles } from './bundle.js';
import {
  avifClaiming,
  pngBomb,
  pngClaiming,
  tiffClaiming,
  tiffIfdAfter,
  truncatedTiff,
} from '../src/hostile/generators.js';
import { limit } from '../../../test/machine.mjs';

let files: Bundles;
let scratch = '';
beforeAll(async () => {
  files = await bundles();
  scratch = mkdtempSync(path.join(os.tmpdir(), 'imageprep-core-'));
});
afterAll(() => {
  removeBundles();
  rmSync(scratch, { recursive: true, force: true });
});

const refusal = (fn: () => void): string => {
  try {
    fn();
  } catch (error) {
    return (error as Refusal).code;
  }
  return 'accepted';
};

describe('pre-admission', () => {
  it('refuses by the contract codes', () => {
    const limits = DEFAULT_IMAGE_LIMITS;
    expect(refusal(() => admitFileSize(limits.maxFileBytes + 1, limits.maxFileBytes))).toBe(
      'file_too_large',
    );
    expect(refusal(() => admitFileSize(limits.maxFileBytes, limits.maxFileBytes))).toBe('accepted');
    // fail closed: a size that is not a number is refused, a limit that is not one is a TypeError
    for (const bytes of [Number.NaN, -1, undefined as unknown as number]) {
      expect(refusal(() => admitFileSize(bytes, limits.maxFileBytes))).toBe('file_too_large');
    }
    for (const max of [Number.NaN, 0, Number.POSITIVE_INFINITY, undefined as unknown as number]) {
      expect(() => admitFileSize(1, max)).toThrow(TypeError);
    }
    expect(refusal(() => admitDimensions(10_001, 10, limits))).toBe('dimension_too_large');
    expect(refusal(() => admitDimensions(10, 10_001, limits))).toBe('dimension_too_large');
    expect(refusal(() => admitDimensions(8000, 8000, limits))).toBe('too_many_pixels');
    expect(refusal(() => admitDimensions(10_000, 5000, limits))).toBe('accepted');
    for (const [w, h] of [
      [0, 5],
      [5, 0],
      [-1, 5],
      [1.5, 5],
      [Number.NaN, 5],
      [2 ** 60, 2],
    ]) {
      expect(refusal(() => admitDimensions(w as number, h as number, limits))).toBe(
        'invalid_dimensions',
      );
    }
  });

  it('refuses a run whose estimated peak does not fit', () => {
    expect(estimatePeakBytes(1000, 1000, 8, 2)).toBe(16_000_000);
    expect(refusal(() => admitMemory(17 * 2 ** 20, 16 * 2 ** 20))).toBe('too_much_memory');
    expect(refusal(() => admitMemory(2 ** 20, 16 * 2 ** 20))).toBe('accepted');
  });
});

describe('the header probe', () => {
  it('reads the claimed size of each format', () => {
    expect(probeHeader(pngClaiming(30_000, 20_000))).toEqual({
      format: 'png',
      width: 30_000,
      height: 20_000,
    });
    expect(probeHeader(tiffClaiming(40_000, 30_000))).toEqual({
      format: 'tiff',
      width: 40_000,
      height: 30_000,
    });
    expect(probeHeader(avifClaiming(4000, 3000))).toEqual({
      format: 'avif',
      width: 4000,
      height: 3000,
    });
    // BMP is not a decoded format (JPEG, PNG, WebP, AVIF, TIFF are): refused
    expect(() => probeHeader(Buffer.concat([Buffer.from('BM'), Buffer.alloc(30)]))).toThrow(
      HeaderError,
    );
    const big = Buffer.alloc(20);
    big.write('MM', 0, 'latin1');
    expect(() => probeHeader(big)).toThrow(HeaderError);
  });

  it('reads JPEG past other segments and refuses one that never reaches a frame header', () => {
    const app = Buffer.from([0xff, 0xe1, 0x00, 0x06, 1, 2, 3, 4]);
    const sof = Buffer.from([
      0xff, 0xc0, 0, 17, 8, 0x1f, 0x40, 0x0f, 0xa0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
    ]);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app, Buffer.from([0xff, 0xff]), sof]);
    expect(probeHeader(jpeg)).toEqual({ format: 'jpeg', width: 4000, height: 8000 });
    const endless = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      ...Array.from({ length: 600 }, () => app),
    ]);
    expect(() => probeHeader(endless)).toThrow(HeaderError);
    expect(() => probeHeader(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toThrow(/frame header/);
    expect(() => probeHeader(Buffer.from([0xff, 0xd8, 0x00, 0x00, 0, 0]))).toThrow(/marker/);
    expect(() => probeHeader(Buffer.from([0xff, 0xd8, 0xff, 0xc0]))).toThrow(/truncated/);
  });

  it('reads the three WebP forms', () => {
    const head = (chunk: string, body: Buffer) =>
      Buffer.concat([
        Buffer.from('RIFF\0\0\0\0WEBP'),
        Buffer.from(chunk, 'latin1'),
        Buffer.alloc(4),
        body,
      ]);
    const x = Buffer.alloc(14);
    x.writeUIntLE(999, 4, 3);
    x.writeUIntLE(1999, 7, 3);
    expect(probeHeader(head('VP8X', x))).toEqual({ format: 'webp', width: 1000, height: 2000 });
    const l = Buffer.alloc(14);
    l.writeUInt32LE(99 | (199 << 14), 1);
    expect(probeHeader(head('VP8L', l))).toEqual({ format: 'webp', width: 100, height: 200 });
    const lossy = Buffer.alloc(14);
    lossy.writeUInt16LE(640, 6);
    lossy.writeUInt16LE(480, 8);
    expect(probeHeader(head('VP8 ', lossy))).toEqual({ format: 'webp', width: 640, height: 480 });
    expect(() => probeHeader(head('ABCD', Buffer.alloc(16)))).toThrow(HeaderError);
  });

  it('refuses the unknown, the truncated and the odd as a HeaderError, never a crash', () => {
    for (const bytes of [
      Buffer.alloc(0),
      Buffer.from('not an image at all'),
      pngClaiming(5, 5).subarray(0, 20),
      Buffer.from('\x89PNG\r\n\x1a\n\0\0\0\rXXXX00000000'),
      truncatedTiff(),
      Buffer.from('BM'),
    ]) {
      expect(() => probeHeader(bytes)).toThrow(HeaderError);
    }
    const odd = tiffClaiming(5, 5);
    odd.writeUInt16LE(5, 8 + 2 + 2); // a tag type that is neither SHORT nor LONG
    expect(() => probeHeader(odd)).toThrow(/odd tag/);
    const blank = tiffClaiming(0, 0);
    expect(() => probeHeader(blank)).toThrow(/without a size/);
    const notTiff = tiffClaiming(5, 5);
    notTiff.writeUInt16LE(43, 2);
    expect(() => probeHeader(notTiff)).toThrow(/not a TIFF/);
    const short = tiffClaiming(5, 5);
    short.writeUInt16LE(3, 10 + 2);
    short.writeUInt16LE(77, 10 + 8);
    expect(probeHeader(short)).toMatchObject({ width: 77 });
  });
});

describe('private folders', () => {
  it('makes owner-only folders, removes them, and removes them after a throw', async () => {
    const dir = makeWorkDir(scratch);
    if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700);
    removeWorkDir(dir);
    expect(existsSync(dir)).toBe(false);
    let kept = '';
    await expect(
      withWorkDir(async (folder) => {
        kept = folder;
        throw new Error('boom');
      }, scratch),
    ).rejects.toThrow('boom');
    expect(existsSync(kept)).toBe(false);
    expect(await withWorkDir((folder) => existsSync(folder), scratch)).toBe(true);
  });

  it('sweeps only the folders of dead hosts, by name, and never follows a link', () => {
    const root = realPath(mkdtempSync(path.join(scratch, 'sweep-')));
    const dead = makeWorkDir(root, 2_000_000_001);
    const alive = makeWorkDir(root, 1234);
    const old = makeWorkDir(root, 1234);
    const mine = makeWorkDir(root);
    const other = path.join(root, 'something-else');
    mkdirSync(other);
    const victim = path.join(root, 'victim');
    mkdirSync(victim);
    writeFileSync(path.join(victim, 'keep.txt'), 'x');
    const linked = path.join(root, 'imageprep-worker-2000000002-LINK');
    let madeLink = true;
    try {
      symlinkSync(victim, linked);
    } catch {
      madeLink = false; // Windows without the privilege
    }
    const past = new Date(Date.now() - 10 * 3600_000);
    utimesSync(old, past, past);
    const removed = sweepWorkDirs(root, { alive: (pid) => pid === 1234 || pid === process.pid });
    expect(removed.sort()).toEqual([dead, old].sort());
    expect(existsSync(alive) && existsSync(mine) && existsSync(other)).toBe(true);
    expect(existsSync(path.join(victim, 'keep.txt'))).toBe(true);
    expect(!madeLink || existsSync(linked)).toBe(true);
    expect(sweepWorkDirs(path.join(root, 'missing'))).toEqual([]);
    // The real liveness test, in a root of its own: this process is alive, a huge pid is not. (Not the root above:
    // whether pid 1234 runs depends on the machine, and on the CI runners it does not.)
    const real = realPath(mkdtempSync(path.join(scratch, 'sweep-real-')));
    const ours = makeWorkDir(real);
    const gone = makeWorkDir(real, 2_000_000_009);
    expect(sweepWorkDirs(real)).toEqual([gone]);
    expect(existsSync(ours)).toBe(true);
  });
});

describe('the protocol, worker side', () => {
  it('believes only a typed message with an integer id, and ignores a failure kind a worker invents', () => {
    expect(decodeWorker('{"type":"ready"}')).toEqual({ type: 'ready' });
    expect(decodeWorker('{"type":"result","id":3,"value":[1]}')).toEqual({
      type: 'result',
      id: 3,
      value: [1],
    });
    expect(decodeWorker('{"type":"progress","id":3,"value":0.5}')).toMatchObject({
      type: 'progress',
    });
    expect(
      decodeWorker(
        '{"type":"error","id":1,"message":"x","kind":"budget","code":"too_many_pixels"}',
      ),
    ).toEqual({
      type: 'error',
      id: 1,
      message: 'x',
      code: 'too_many_pixels',
    });
    expect(decodeWorker('{"type":"error","id":1,"code":"Bad Code!"}')).toEqual({
      type: 'error',
      id: 1,
      message: 'failed',
    });
    const long = decodeWorker(`{"type":"error","id":1,"message":"${'a'.repeat(2000)}"}`);
    expect((long as { message: string }).message).toHaveLength(500);
    for (const line of [
      '{"type":"result"}',
      '{"type":"result","id":1.5}',
      '{"type":"init","id":1}',
      '{"type":"x","id":1}',
    ]) {
      expect(() => decodeWorker(line)).toThrow(ProtocolError);
    }
  });
});

describe('the parse worker', () => {
  const parse = parseHandler();
  const ctx = { signal: new AbortController().signal, progress: () => {}, log: () => {} };

  it('runs only the ops it lists, with a path', () => {
    for (const payload of [
      { op: 'rm' },
      { op: '__proto__' },
      { op: 'toString' },
      'x',
      null,
      { op: 'probe' },
      { op: 'probe', path: '' },
    ]) {
      expect(() => parse(payload, ctx)).toThrow(CodedError);
    }
  });

  it('turns an unreadable file into one code', () => {
    const file = path.join(scratch, 'junk.bin');
    writeFileSync(file, 'junk junk junk');
    expect(() => parse({ op: 'probe', path: file }, ctx)).toThrow(/unknown format/);
    expect(() => parse({ op: 'probe', path: path.join(scratch, 'missing') }, ctx)).toThrow(
      CodedError,
    );
    writeFileSync(file, pngClaiming(7, 9));
    expect(parse({ op: 'probe', path: file }, ctx)).toEqual({ format: 'png', width: 7, height: 9 });
  });
});

describe('probeFile, runWorker and createRunIn', () => {
  const options = () => ({ entry: files.parse });

  it('admits a normal image and refuses a hostile one before any decode', async () => {
    const good = path.join(scratch, 'good.png');
    writeFileSync(good, pngClaiming(800, 600));
    expect(await probeFile(good, options())).toEqual({ format: 'png', width: 800, height: 600 });
    const huge = path.join(scratch, 'huge.png');
    writeFileSync(huge, pngClaiming(2_000_000_000, 2_000_000_000));
    await expect(probeFile(huge, options())).rejects.toMatchObject({ code: 'dimension_too_large' });
    const many = path.join(scratch, 'many.png');
    writeFileSync(many, pngBomb(9000, 9000).subarray(0, 4096));
    await expect(probeFile(many, options())).rejects.toMatchObject({ code: 'too_many_pixels' });
    const junk = path.join(scratch, 'junk.png');
    writeFileSync(junk, 'x'.repeat(100));
    await expect(probeFile(junk, options())).rejects.toMatchObject({ code: 'unreadable_image' });
    await expect(
      probeFile(good, { ...options(), limits: { ...DEFAULT_IMAGE_LIMITS, maxFileBytes: 10 } }),
    ).rejects.toMatchObject({ code: 'file_too_large' });
    await expect(
      probeFile(good, {
        ...options(),
        limits: { ...DEFAULT_IMAGE_LIMITS, maxFileBytes: Number.NaN },
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('passes a worker error through (not a refusal) when the worker itself fails', async () => {
    await expect(
      probeFile(path.join(scratch, 'good.png'), { entry: files.worker }),
    ).rejects.toBeInstanceOf(ProcError);
  });

  it('createRunIn runs the kind with its profile, and refuses a kind with no entry', async () => {
    const runIn = createRunIn({ entries: { parse: files.worker } });
    expect(
      await runIn(
        'parse',
        { op: 'echo', value: 5 },
        { deadlineMs: limit(20_000), memoryBytes: 2 ** 32 },
      ),
    ).toBe(5);
    await expect(runIn('upscale', {}, { deadlineMs: 1000, memoryBytes: 2 ** 30 })).rejects.toThrow(
      /no worker/,
    );
    expect(builtinWorkerEntry('parse', '/dist')).toBe(
      path.join('/dist', 'workers', 'procs-parse.mjs'),
    );
  });

  it('runWorker cancels on abort and kills a worker that ignores it', async () => {
    const controller = new AbortController();
    const polite = runWorker({
      entry: files.worker,
      payload: { op: 'cancelled' },
      deadlineMs: limit(20_000),
      memoryBytes: 2 ** 32,
      signal: controller.signal,
      onProgress: () => controller.abort(), // it is running
    });
    expect(await polite).toBe('aborted');
    const early = AbortSignal.abort();
    await expect(
      runWorker({
        entry: files.worker,
        payload: { op: 'echo' },
        deadlineMs: limit(20_000),
        memoryBytes: 2 ** 32,
        signal: early,
      }),
    ).rejects.toMatchObject({ kind: 'aborted' });
    // a cancel that reaches the worker before it is ready: its request is held, then refused, never run
    const before = new AbortController();
    const held = runWorker({
      entry: files.worker,
      payload: { op: 'spin' },
      deadlineMs: limit(20_000),
      memoryBytes: 2 ** 32,
      signal: before.signal,
    });
    before.abort();
    await expect(held).rejects.toMatchObject({
      kind: 'aborted',
      message: 'the call was aborted and its worker stopped',
    });
    const rude = new AbortController();
    await expect(
      runWorker({
        entry: files.worker,
        payload: { op: 'spin' },
        deadlineMs: limit(20_000),
        memoryBytes: 2 ** 32,
        signal: rude.signal,
        onProgress: () => rude.abort(),
        cancelGraceMs: 300,
      }),
    ).rejects.toMatchObject({
      kind: 'aborted',
      message: expect.stringContaining('did not stop in time'),
    });
    // a deadline that passes while the abort's grace runs is still the deadline's
    const late = new AbortController();
    await expect(
      runWorker({
        entry: files.worker,
        payload: { op: 'spin' },
        deadlineMs: 1500,
        memoryBytes: 2 ** 32,
        signal: late.signal,
        onProgress: () => late.abort(),
        cancelGraceMs: 60_000,
      }),
    ).rejects.toMatchObject({ kind: expect.stringMatching(/^(budget|deadline)$/) });
  });

  it('refuses limits that are not positive finite numbers, and passes cancel and progress through RunIn', async () => {
    await expect(
      runWorker({ entry: files.worker, payload: {}, deadlineMs: 1000, memoryBytes: Number.NaN }),
    ).rejects.toThrow(TypeError);
    const runIn = createRunIn({ entries: { parse: files.worker } });
    const fractions: number[] = [];
    await runIn(
      'parse',
      { op: 'progress' },
      { deadlineMs: limit(20_000), memoryBytes: 2 ** 32, onProgress: (f) => fractions.push(f) },
    );
    expect(fractions).toEqual([1]);
    const controller = new AbortController();
    expect(
      await runIn(
        'parse',
        { op: 'cancelled' },
        {
          deadlineMs: limit(20_000),
          memoryBytes: 2 ** 32,
          signal: controller.signal,
          onProgress: () => controller.abort(),
        },
      ),
    ).toBe('aborted');
  });

  it('carries a worker handler’s refusal code to the caller', async () => {
    await expect(
      runWorker({
        entry: files.parse,
        payload: { op: 'rm' },
        deadlineMs: limit(20_000),
        memoryBytes: 2 ** 32,
      }),
    ).rejects.toMatchObject({ kind: 'failed', code: 'parse_not_allowed' });
  });
});

describe('structure far into a file', () => {
  const folder = () => mkdtempSync(path.join(os.tmpdir(), 'imageprep-far-'));

  it('finds a TIFF IFD after megabytes of strips, by offsets', () => {
    const dir = folder();
    try {
      const tiff = path.join(dir, 'far.tif');
      writeFileSync(tiff, tiffIfdAfter(6000, 4000, 3 * 2 ** 20));
      expect(withSource(tiff, probeSource)).toEqual({ format: 'tiff', width: 6000, height: 4000 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bounds what it reads: a past-the-end IFD and a read too large', () => {
    expect(() => probeHeader(tiffIfdAfter(5, 5, 100).subarray(0, 60))).toThrow(HeaderError);
    const source = bufferSource(Buffer.alloc(10));
    expect(() => source.read(-1, 4)).toThrow(HeaderError);
    expect(() => source.read(0, MAX_READ + 1)).toThrow(HeaderError);
    expect(source.read(8, 100)).toHaveLength(2);
  });

  it('caps the AVIF walk in total, not per level (nested boxes cannot multiply the reads)', () => {
    const boxOf = (type: string, body: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(8 + body.length, 0);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, body]);
    };
    const ftyp = boxOf('ftyp', Buffer.from('avif\0\0\0\0avifmif1'));
    // 1100 empty boxes in one level: past the total, so refused, where a per-level cap would only stop.
    const many = Buffer.concat([
      ftyp,
      ...Array.from({ length: 1100 }, () => boxOf('free', Buffer.alloc(0))),
    ]);
    expect(() => probeHeader(many)).toThrow(/too many boxes/);
    // 600 `meta` boxes holding 600 empty boxes each would be 360,000 reads with a cap per level: refused early.
    const inner = Buffer.concat(Array.from({ length: 600 }, () => boxOf('free', Buffer.alloc(0))));
    const meta = boxOf('meta', Buffer.concat([Buffer.alloc(4), inner]));
    const nested = Buffer.concat([ftyp, ...Array.from({ length: 600 }, () => meta)]);
    expect(() => probeHeader(nested)).toThrow(/too many boxes/);
    expect(probeHeader(avifClaiming(64, 48))).toMatchObject({
      format: 'avif',
      width: 64,
      height: 48,
    });
  });

  it('reads a file by descriptor without loading it (fdSource)', () => {
    const dir = folder();
    try {
      const file = path.join(dir, 'a.png');
      writeFileSync(file, pngClaiming(12, 34));
      expect(withSource(file, (source) => [source.size, source.read(16, 4).length])).toEqual([
        pngClaiming(12, 34).length,
        4,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('staging and paths a worker names', () => {
  // A star cannot be in a Windows file name; a comma can, and is what the flags cannot carry there.
  const awkward = process.platform === 'win32' ? 'photo, 2024' : 'photo, 2024*';
  it('stages a regular file as a copy under a fixed name and refuses links and folders', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-stage-'));
    const work = makeWorkDir(dir);
    try {
      const source = path.join(dir, `${awkward}.png`);
      writeFileSync(source, pngClaiming(3, 4));
      const staged = await stageInput(source, work);
      expect(path.basename(staged.path)).toBe('input.bin');
      expect(staged.size).toBe(pngClaiming(3, 4).length);
      expect(readFileSync(staged.path)).toEqual(pngClaiming(3, 4));
      // the fixed name is taken: never written over
      await expect(stageInput(source, work)).rejects.toThrow();
      await expect(stageInput(dir, work, { name: 'other.bin' })).rejects.toThrow(/regular/);
      if (process.platform !== 'win32') {
        symlinkSync(source, path.join(dir, 'link.png'));
        await expect(
          stageInput(path.join(dir, 'link.png'), work, { name: 'l.bin' }),
        ).rejects.toThrow(/regular/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('copies a file of several chunks, and refuses one past its limit without leaving a partial copy', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-stage-'));
    const work = makeWorkDir(dir);
    try {
      const source = path.join(dir, 'big.bin');
      const bytes = Buffer.alloc(2.5 * 2 ** 20 + 7);
      for (let i = 0; i < bytes.length; i += 4096) bytes[i] = i & 0xff;
      writeFileSync(source, bytes);
      const staged = await stageInput(source, work);
      expect(staged.size).toBe(bytes.length);
      expect(readFileSync(staged.path).equals(bytes)).toBe(true);
      await expect(
        stageInput(source, work, { name: 'capped.bin', maxBytes: 2 ** 20 }),
      ).rejects.toThrow(/limit/);
      expect(existsSync(path.join(work, 'capped.bin'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('checks the cap and the name before it opens anything', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-stage-'));
    const work = makeWorkDir(dir);
    try {
      const source = path.join(dir, 'photo.png');
      writeFileSync(source, pngClaiming(3, 4));
      let opened = 0;
      const beforeOpen = () => {
        opened += 1;
      };
      for (const maxBytes of [Number.NaN, 0, -5, Number.POSITIVE_INFINITY]) {
        await expect(stageInput(source, work, { maxBytes, beforeOpen })).rejects.toThrow(
          /maxBytes must be a positive finite number/,
        );
      }
      for (const name of ['../escape.bin', '/etc/x', '']) {
        await expect(stageInput(source, work, { name, beforeOpen })).rejects.toThrow();
      }
      // nothing reached the open, so no handle can be left behind
      expect(opened).toBe(0);
      expect(existsSync(path.join(dir, 'escape.bin'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The old `lstat` then `copyFileSync` followed whatever the path named at copy time.
  it.skipIf(process.platform === 'win32')(
    'refuses a link swapped in after the check, and never copies what it points at',
    async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-swap-'));
      const work = makeWorkDir(dir);
      try {
        const source = path.join(dir, 'photo.png');
        const secret = path.join(dir, 'secret.txt');
        writeFileSync(source, pngClaiming(3, 4));
        writeFileSync(secret, 'SECRET-CANARY');
        await expect(
          stageInput(source, work, {
            beforeOpen: () => {
              rmSync(source);
              symlinkSync(secret, source);
            },
          }),
        ).rejects.toThrow(/regular/);
        expect(existsSync(path.join(work, 'input.bin'))).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a FIFO, given or swapped in, without blocking on it',
    async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-fifo-'));
      const work = makeWorkDir(dir);
      try {
        const fifo = path.join(dir, 'pipe.png');
        execFileSync('mkfifo', [fifo]);
        await expect(stageInput(fifo, work)).rejects.toThrow(/regular/);
        const source = path.join(dir, 'photo.png');
        writeFileSync(source, pngClaiming(3, 4));
        // nobody ever writes to the FIFO: an open without O_NONBLOCK would hang here
        await expect(
          stageInput(source, work, {
            beforeOpen: () => {
              rmSync(source);
              execFileSync('mkfifo', [source]);
            },
          }),
        ).rejects.toThrow(/regular/);
        expect(existsSync(path.join(work, 'input.bin'))).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('refuses a different regular file swapped in after the check (the descriptor names another inode)', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-swap-'));
    const work = makeWorkDir(dir);
    try {
      const source = path.join(dir, 'photo.png');
      const other = path.join(dir, 'other.png');
      writeFileSync(source, pngClaiming(3, 4));
      writeFileSync(other, 'SECRET-CANARY');
      await expect(
        stageInput(source, work, { beforeOpen: () => renameSync(other, source) }),
      ).rejects.toThrow(/changed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolveInside refuses what is not a plain name in the folder', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-inside-'));
    try {
      expect(resolveInside(dir, 'a/b.png')).toBe(path.join(dir, 'a', 'b.png'));
      for (const bad of [
        '',
        '..',
        '../x',
        'a/../../x',
        '/etc/passwd',
        'C:\\x',
        '\\\\host\\share\\x',
        'a\0b',
      ]) {
        expect(() => resolveInside(dir, bad)).toThrow();
      }
      try {
        symlinkSync('/etc', path.join(dir, 'l'));
        expect(() => resolveInside(dir, 'l')).toThrow(/link/);
      } catch (error) {
        expect((error as NodeJS.ErrnoException).code).toBe('EPERM');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('probeFile works for a path with a comma (and a star on POSIX), and refuses a link or a folder', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-pf-'));
    try {
      const file = path.join(dir, awkward, 'a.png');
      mkdirSync(path.dirname(file));
      writeFileSync(file, pngClaiming(40, 30));
      expect(await probeFile(file, { entry: files.parse })).toMatchObject({ width: 40 });
      await expect(probeFile(path.dirname(file), { entry: files.parse })).rejects.toMatchObject({
        code: 'unreadable_image',
      });
      await expect(
        probeFile(path.join(dir, 'missing'), { entry: files.parse }),
      ).rejects.toMatchObject({
        code: 'unreadable_image',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
