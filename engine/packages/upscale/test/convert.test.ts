// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The checkpoint reader and the ONNX writer: the committed torch-saved small network reads back exactly, hostile or
// unexpected files are refused without running anything, and the model they make runs in ONNX Runtime.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildRrdbnetOnnx, X4PLUS } from '../src/onnx.js';
import { CheckpointError, readCheckpoint, readStoredZip, type Tensor } from '../src/pth.js';
import { TINY, fixtures, ort, sha256, tinyModel } from './helpers.js';

const tinyPth = () => new Uint8Array(readFileSync(path.join(fixtures, 'tiny.pth')));

/** A zip of stored entries (CRCs left 0: the reader does not check them, the archive is pinned by its hash). */
function storedZip(
  entries: Record<string, Uint8Array>,
  options: { method?: number } = {},
): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const n = enc.encode(name);
    const local = new Uint8Array(30 + n.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, options.method ?? 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, n.length, true);
    local.set(n, 30);
    const cd = new Uint8Array(46 + n.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, options.method ?? 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, n.length, true);
    cv.setUint32(42, offset, true);
    cd.set(n, 46);
    locals.push(local, data);
    central.push(cd);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const parts = [...locals, ...central, eocd];
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const bytes = (...xs: Array<number | string>): Uint8Array => {
  const out: number[] = [];
  for (const x of xs) {
    if (typeof x === 'number') out.push(x);
    else for (const c of new TextEncoder().encode(x)) out.push(c);
  }
  return Uint8Array.from(out);
};
const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
const unicode = (s: string) =>
  [0x58, ...u32(new TextEncoder().encode(s).length), s] as Array<number | string>;

/** A checkpoint with one tensor `w` of `shape` over storage "0" of `numel` floats, stride as given. */
function checkpoint(options: {
  shape?: number[];
  stride?: number[];
  numel?: number;
  storageBytes?: number;
  global?: string;
  byteorder?: string;
  pickle?: Uint8Array;
}): Uint8Array {
  const shape = options.shape ?? [2];
  const stride = options.stride ?? [1];
  const numel = options.numel ?? 2;
  const tuple = (xs: number[]) => [
    0x28,
    ...xs.flatMap((x) => (x < 0 ? [0x4a, ...u32(x >>> 0)] : [0x4b, x])),
    0x74,
  ];
  const pickle =
    options.pickle ??
    bytes(
      0x80,
      2,
      0x7d, // {}
      ...unicode('w'),
      'c',
      options.global ?? 'torch._utils\n_rebuild_tensor_v2\n',
      0x28, // MARK (args)
      0x28,
      ...unicode('storage'),
      'ctorch\nFloatStorage\n',
      ...unicode('0'),
      ...unicode('cpu'),
      0x4b,
      numel,
      0x74,
      0x51, // BINPERSID
      0x4b,
      0, // offset
      ...tuple(shape),
      ...tuple(stride),
      0x89, // requires_grad False
      0x4e, // hooks None
      0x74, // TUPLE
      0x52, // REDUCE
      0x73, // SETITEM
      0x2e,
    );
  const entries: Record<string, Uint8Array> = {
    'archive/data.pkl': pickle,
    'archive/data/0': new Uint8Array(options.storageBytes ?? numel * 4),
  };
  if (options.byteorder) entries['archive/byteorder'] = new TextEncoder().encode(options.byteorder);
  return storedZip(entries);
}

describe('readCheckpoint', () => {
  it('reads the torch-saved small network inside its params_ema wrapper', () => {
    const w = readCheckpoint(tinyPth());
    // 1 block x 3 dense blocks x 5 convs, plus first, body, up1, up2, hr, last: weight and bias each
    expect(w.size).toBe((1 * 3 * 5 + 6) * 2);
    expect(w.get('conv_first.weight')!.shape).toEqual([8, 3, 3, 3]);
    expect(w.get('body.0.rdb3.conv5.weight')!.shape).toEqual([8, 8 + 4 * 4, 3, 3]);
    expect(w.get('conv_last.bias')!.data).toEqual(Float32Array.of(0.5, 0.5, 0.5));
  });

  it('reads a hand-made checkpoint and its tensor values', () => {
    const zip = checkpoint({});
    const data = new Float32Array([1.5, -2]);
    // the storage entry is the second local entry: find it and write the floats there
    const entries = readStoredZip(zip);
    entries.get('archive/data/0')!.set(new Uint8Array(data.buffer));
    expect(readCheckpoint(zip).get('w')).toEqual({ shape: [2], data });
  });

  it.each([
    ['a global outside the three', { global: 'os\nsystem\n' }, /os system is not allowed/],
    ['a non-contiguous tensor', { shape: [2, 2], stride: [1, 2], numel: 4 }, /not contiguous/],
    ['a storage shorter than the tensor', { numel: 1 }, /out of range/],
    ['a storage file of the wrong size', { storageBytes: 4 }, /out of range/],
    ['a big-endian checkpoint', { byteorder: 'big' }, /big-endian/],
    ['a negative size', { shape: [-2], stride: [1] }, /negative size/],
  ])('refuses %s', (_name, options, message) => {
    expect(() => readCheckpoint(checkpoint(options))).toThrow(message);
  });

  it.each([
    ['an unknown opcode', bytes(0x80, 2, 0x69), /opcode 0x69/],
    ['a truncated pickle', bytes(0x80, 2, 0x58, 9, 0, 0, 0, 'ab'), /truncated/],
    ['a stack that does not end in one value', bytes(0x80, 2, 0x7d, 0x7d, 0x2e), /bad stack/],
    ['a memo miss', bytes(0x80, 2, 0x68, 5), /memo miss/],
    ['a newer protocol', bytes(0x80, 5), /too new/],
    ['an empty stack', bytes(0x80, 2, 0x85), /underflow/],
    ['a list as the state dict', bytes(0x80, 2, 0x5d, 0x2e), /not a dict/],
    [
      'a value that is not a tensor',
      bytes(0x80, 2, 0x7d, ...unicode('w'), 0x4b, 1, 0x73, 0x2e),
      /w is not a tensor/,
    ],
    ['a non-string key', bytes(0x80, 2, 0x7d, 0x4b, 1, 0x4b, 1, 0x73, 0x2e), /not a string/],
    [
      'a call of the storage class',
      bytes(0x80, 2, 'ctorch\nFloatStorage\n', 0x29, 0x52, 0x2e),
      /cannot be called/,
    ],
    ['an odd SETITEMS', bytes(0x80, 2, 0x7d, 0x28, 0x4b, 1, 0x75, 0x2e), /odd count/],
    ['a mark that is missing', bytes(0x80, 2, 0x74), /mark missing/],
    ['a bad persistent id', bytes(0x80, 2, 0x4b, 1, 0x51, 0x2e), /persistent id/],
    ['a BUILD on a list', bytes(0x80, 2, 0x5d, 0x7d, 0x62, 0x2e), /BUILD on a non-dict/],
    ['an APPEND on a dict', bytes(0x80, 2, 0x7d, 0x4b, 1, 0x61, 0x2e), /APPEND on a non-list/],
  ])('refuses %s', (_name, pickle, message) => {
    expect(() => readCheckpoint(checkpoint({ pickle }))).toThrow(message);
  });

  it('accepts the opcodes a state dict may use', () => {
    const pickle = bytes(
      0x80,
      2,
      0x7d,
      0x71,
      0, // dict, BINPUT 0
      0x28,
      ...unicode('a'),
      0x5d,
      0x4e,
      0x61,
      0x28,
      0x88,
      0x89,
      0x65,
      0x75, // {'a': [None, True, False]}
      0x7d,
      0x72,
      ...u32(7),
      0x62, // BUILD with a dict (an OrderedDict's _metadata), LONG_BINPUT 7
      0x2e,
    );
    expect(() => readCheckpoint(checkpoint({ pickle }))).toThrow(/a is not a tensor/);
    const ints = bytes(
      0x80,
      2,
      0x29,
      0x4b,
      1,
      0x4d,
      2,
      1,
      0x4a,
      ...u32(0xffffffff),
      0x87,
      0x86,
      0x6a,
      ...u32(0),
      0x2e,
    );
    expect(() => readCheckpoint(checkpoint({ pickle: ints }))).toThrow(/memo miss/);
    const memo = bytes(0x80, 2, 0x8c, 1, 'k', 0x71, 1, 0x68, 1, 0x86, 0x7d, 0x2e);
    expect(() => readCheckpoint(checkpoint({ pickle: memo }))).toThrow(/bad stack/);
  });
});

describe('readStoredZip', () => {
  it('refuses what is not a plain stored zip', () => {
    expect(() => readStoredZip(new Uint8Array(10))).toThrow(CheckpointError);
    expect(() => readStoredZip(new Uint8Array(100))).toThrow(/not a zip/);
    expect(() => readStoredZip(storedZip({ a: Uint8Array.of(1) }, { method: 8 }))).toThrow(
      /compressed/,
    );
    expect(() => readStoredZip(storedZip({ a: Uint8Array.of(1), b: Uint8Array.of(2) }), 1)).toThrow(
      /too many/,
    );
    const good = storedZip({ a: Uint8Array.of(1, 2) });
    expect([...readStoredZip(good).get('a')!]).toEqual([1, 2]);
    const noLocal = good.slice();
    noLocal[0] = 0;
    expect(() => readStoredZip(noLocal)).toThrow(/no local header/);
    expect(() => readCheckpoint(good)).toThrow(/no data.pkl/);
  });
});

describe('buildRrdbnetOnnx', () => {
  it('is deterministic, so the model has one SHA-256', () => {
    const w = readCheckpoint(tinyPth());
    expect(sha256(buildRrdbnetOnnx(w, TINY))).toBe(sha256(buildRrdbnetOnnx(w, TINY)));
  });

  it('refuses missing, misshapen and unused weights', () => {
    const w = readCheckpoint(tinyPth());
    expect(() => buildRrdbnetOnnx(w)).toThrow(/expected \[64, 3, 3, 3\]/); // x4plus is 64 features
    expect(X4PLUS).toEqual({ numFeat: 64, numGrow: 32, numBlock: 23 });
    const missing = new Map(w);
    missing.delete('conv_hr.bias');
    expect(() => buildRrdbnetOnnx(missing, TINY)).toThrow(/conv_hr.bias is missing/);
    const extra = new Map<string, Tensor>(w);
    extra.set('stray', { shape: [1], data: new Float32Array(1) });
    expect(() => buildRrdbnetOnnx(extra, TINY)).toThrow(/does not use: stray/);
  });

  it('runs in ONNX Runtime with a dynamic size and gives x4', async () => {
    const model = tinyModel();
    const session = await ort.InferenceSession.create(model.file, { executionProviders: ['cpu'] });
    for (const [h, w] of [
      [5, 7],
      [12, 3],
    ] as const) {
      const out = await session.run({
        input: new ort.Tensor('float32', new Float32Array(3 * h * w), [1, 3, h, w]),
      });
      expect(out['output']!.dims).toEqual([1, 3, h * 4, w * 4]);
    }
    await session.release();
  });
});
