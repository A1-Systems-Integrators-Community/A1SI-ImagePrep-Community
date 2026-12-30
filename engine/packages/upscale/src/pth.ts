// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Reads a PyTorch checkpoint (the zip format torch has written since 1.6) holding a state dict of float32 tensors:
// the Real-ESRGAN x4plus weights. Only what that file uses is accepted: stored (uncompressed) zip entries, pickle
// protocol 2 with three globals (`collections.OrderedDict`, `torch._utils._rebuild_tensor_v2`, `torch.FloatStorage`),
// contiguous tensors. Anything else is refused: no code from the file ever runs (there is no general unpickler here).

export class CheckpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckpointError';
  }
}

export interface Tensor {
  shape: number[];
  data: Float32Array;
}

const fail = (message: string): never => {
  throw new CheckpointError(message);
};

// ---- Zip (stored entries only) ---------------------------------------------------------------------------------

/** The stored entries of a zip, by name, as views into `bytes`. */
export function readStoredZip(bytes: Uint8Array, maxEntries = 4096): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocd = 22;
  if (bytes.length < minEocd) fail('not a zip file');
  let eocd = -1;
  // The end record is within the last 64 KiB + 22 bytes (its comment is at most 65,535 bytes).
  for (let i = bytes.length - minEocd; i >= Math.max(0, bytes.length - minEocd - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) fail('not a zip file');
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count > maxEntries) fail(`too many zip entries (${count})`);
  if (cdOffset + cdSize > eocd) fail('zip directory out of range');
  const entries = new Map<string, Uint8Array>();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || view.getUint32(p, true) !== 0x02014b50) fail('zip directory corrupt');
    const method = view.getUint16(p + 10, true);
    const compressed = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    if (p + 46 + nameLength > eocd) fail('zip directory corrupt');
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength));
    if (method !== 0 || compressed !== size) fail(`zip entry ${name} is compressed`);
    if (compressed === 0xffffffff || local === 0xffffffff) fail('zip64 is not supported');
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) {
      fail(`zip entry ${name} has no local header`);
    }
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + size > cdOffset) fail(`zip entry ${name} out of range`);
    if (entries.has(name)) fail(`zip entry ${name} twice`);
    entries.set(name, bytes.subarray(start, start + size));
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

// ---- Pickle (the subset a state dict uses) ---------------------------------------------------------------------

const MARK = Symbol('mark');

class Global {
  constructor(readonly name: string) {}
}

class Storage {
  constructor(
    readonly key: string,
    readonly numel: number,
  ) {}
}

class TensorRef {
  constructor(
    readonly storage: Storage,
    readonly offset: number,
    readonly shape: number[],
    readonly stride: number[],
  ) {}
}

const ALLOWED_GLOBALS = new Set([
  'collections OrderedDict',
  'torch._utils _rebuild_tensor_v2',
  'torch FloatStorage',
]);

type Value = unknown;

/**
 * Evaluate the pickle of a state dict. Dicts become `Map`s, tensors `TensorRef`s; anything outside the subset is a
 * `CheckpointError`. Bounded: at most `maxOps` opcodes and a memo of at most `maxOps` entries.
 */
function unpickle(bytes: Uint8Array, maxOps = 1_000_000): Value {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const stack: Value[] = [];
  const memo = new Map<number, Value>();
  let p = 0;
  let ops = 0;
  const need = (n: number) => {
    if (p + n > bytes.length) fail('pickle truncated');
  };
  const u8 = () => (need(1), bytes[p++] as number);
  const u16 = () => (need(2), (p += 2), view.getUint16(p - 2, true));
  const u32 = () => (need(4), (p += 4), view.getUint32(p - 4, true));
  const i32 = () => (need(4), (p += 4), view.getInt32(p - 4, true));
  const pop = (): Value => (stack.length ? stack.pop() : fail('pickle stack underflow'));
  const top = (): Value =>
    stack.length ? stack[stack.length - 1] : fail('pickle stack underflow');
  const popMark = (): Value[] => {
    const at = stack.lastIndexOf(MARK);
    if (at < 0) fail('pickle mark missing');
    const items = stack.splice(at);
    items.shift();
    return items;
  };
  const line = (): string => {
    const end = bytes.indexOf(0x0a, p);
    if (end < 0) fail('pickle truncated');
    const text = decoder.decode(bytes.subarray(p, end));
    p = end + 1;
    return text;
  };
  const text = (n: number): string => {
    need(n);
    const s = decoder.decode(bytes.subarray(p, p + n));
    p += n;
    return s;
  };
  const setItems = (target: Value, items: Value[]) => {
    if (!(target instanceof Map)) fail('pickle SETITEM on a non-dict');
    if (items.length % 2) fail('pickle SETITEMS with an odd count');
    for (let i = 0; i < items.length; i += 2) {
      if (typeof items[i] !== 'string') fail('pickle dict key is not a string');
      (target as Map<string, Value>).set(items[i] as string, items[i + 1]);
    }
  };
  const int = (v: Value): number =>
    typeof v === 'number' && Number.isSafeInteger(v) ? v : fail('pickle: integer expected');
  const ints = (v: Value): number[] =>
    Array.isArray(v) ? v.map(int) : fail('pickle: tuple of integers expected');

  for (;;) {
    if (++ops > maxOps) fail('pickle too long');
    const op = u8();
    switch (op) {
      case 0x80: // PROTO
        if (u8() > 4) fail('pickle protocol too new');
        break;
      case 0x2e: // STOP
        if (stack.length !== 1) fail('pickle ended with a bad stack');
        return stack[0];
      case 0x7d: // EMPTY_DICT
        stack.push(new Map());
        break;
      case 0x5d: // EMPTY_LIST
        stack.push([]);
        break;
      case 0x29: // EMPTY_TUPLE
        stack.push([]);
        break;
      case 0x28: // MARK
        stack.push(MARK);
        break;
      case 0x74: // TUPLE
        stack.push(popMark());
        break;
      case 0x85: // TUPLE1
        stack.push([pop()]);
        break;
      case 0x86: {
        // TUPLE2
        const b = pop();
        stack.push([pop(), b]);
        break;
      }
      case 0x87: {
        // TUPLE3
        const c = pop();
        const b = pop();
        stack.push([pop(), b, c]);
        break;
      }
      case 0x71: // BINPUT
        memo.set(u8(), top());
        break;
      case 0x72: // LONG_BINPUT
        memo.set(u32(), top());
        break;
      case 0x68: // BINGET
      case 0x6a: {
        // LONG_BINGET
        const key = op === 0x68 ? u8() : u32();
        if (!memo.has(key)) fail('pickle memo miss');
        stack.push(memo.get(key));
        break;
      }
      case 0x58: // BINUNICODE
        stack.push(text(u32()));
        break;
      case 0x8c: // SHORT_BINUNICODE
        stack.push(text(u8()));
        break;
      case 0x4b: // BININT1
        stack.push(u8());
        break;
      case 0x4d: // BININT2
        stack.push(u16());
        break;
      case 0x4a: // BININT
        stack.push(i32());
        break;
      case 0x4e: // NONE
        stack.push(null);
        break;
      case 0x88: // NEWTRUE
        stack.push(true);
        break;
      case 0x89: // NEWFALSE
        stack.push(false);
        break;
      case 0x63: {
        // GLOBAL
        const name = `${line()} ${line()}`;
        if (!ALLOWED_GLOBALS.has(name)) fail(`pickle global ${name} is not allowed`);
        stack.push(new Global(name));
        break;
      }
      case 0x51: {
        // BINPERSID: ('storage', FloatStorage, key, location, numel)
        const pid = pop();
        if (
          !Array.isArray(pid) ||
          pid.length !== 5 ||
          pid[0] !== 'storage' ||
          !(pid[1] instanceof Global) ||
          pid[1].name !== 'torch FloatStorage' ||
          typeof pid[2] !== 'string' ||
          !/^[0-9]+$/.test(pid[2])
        ) {
          fail('pickle: unsupported persistent id');
        }
        stack.push(new Storage((pid as string[])[2] as string, int((pid as Value[])[4])));
        break;
      }
      case 0x52: {
        // REDUCE
        const args = pop();
        const fn = pop();
        if (!(fn instanceof Global) || !Array.isArray(args)) fail('pickle: bad REDUCE');
        const name = (fn as Global).name;
        if (name === 'collections OrderedDict') {
          if ((args as Value[]).length) fail('pickle: OrderedDict with arguments');
          stack.push(new Map());
        } else if (name === 'torch._utils _rebuild_tensor_v2') {
          const [storage, offset, size, stride] = args as Value[];
          if (!(storage instanceof Storage)) fail('pickle: tensor without a storage');
          stack.push(new TensorRef(storage as Storage, int(offset), ints(size), ints(stride)));
        } else {
          fail(`pickle: ${name} cannot be called`);
        }
        break;
      }
      case 0x73: {
        // SETITEM
        const value = pop();
        const key = pop();
        setItems(top(), [key, value]);
        break;
      }
      case 0x75: {
        // SETITEMS
        const items = popMark();
        setItems(top(), items);
        break;
      }
      case 0x61: {
        // APPEND
        const value = pop();
        const list = top();
        if (!Array.isArray(list)) fail('pickle APPEND on a non-list');
        (list as Value[]).push(value);
        break;
      }
      case 0x65: {
        // APPENDS
        const items = popMark();
        const list = top();
        if (!Array.isArray(list)) fail('pickle APPENDS on a non-list');
        for (const item of items) (list as Value[]).push(item);
        break;
      }
      case 0x62: // BUILD: an OrderedDict's `_metadata` (module versions), which the weights do not need
        pop();
        if (!(top() instanceof Map)) fail('pickle BUILD on a non-dict');
        break;
      default:
        fail(`pickle opcode 0x${op.toString(16)} is not supported`);
    }
  }
}

/**
 * The state dict of a checkpoint: each tensor's shape and a copy of its float32 values. The published Real-ESRGAN
 * checkpoint wraps its weights in `params_ema` (else `params`).
 */
export function readCheckpoint(bytes: Uint8Array): Map<string, Tensor> {
  const entries = readStoredZip(bytes);
  const pklName = [...entries.keys()].find((n) => /^[^/]+\/data\.pkl$/.test(n));
  if (!pklName) fail('no data.pkl in the checkpoint');
  const prefix = (pklName as string).slice(0, -'data.pkl'.length);
  const order = entries.get(`${prefix}byteorder`);
  if (order && new TextDecoder().decode(order) !== 'little')
    fail('big-endian checkpoints are not supported');
  let root = unpickle(entries.get(pklName as string) as Uint8Array);
  if (!(root instanceof Map)) fail('the checkpoint is not a dict');
  for (const wrapper of ['params_ema', 'params']) {
    if ((root as Map<string, Value>).has(wrapper)) {
      root = (root as Map<string, Value>).get(wrapper);
      break;
    }
  }
  if (!(root instanceof Map)) fail('the state dict is not a dict');
  const out = new Map<string, Tensor>();
  for (const [name, value] of root as Map<string, Value>) {
    if (!(value instanceof TensorRef)) fail(`${name} is not a tensor`);
    const t = value as TensorRef;
    if (t.shape.some((d) => d < 0) || t.stride.some((d) => d < 0))
      fail(`${name} has a negative size`);
    const numel = t.shape.reduce((a, b) => a * b, 1);
    if (!Number.isSafeInteger(numel)) fail(`${name} is too large`);
    let expected = 1;
    for (let i = t.shape.length - 1; i >= 0; i--) {
      if (t.shape[i] !== 1 && t.stride[i] !== expected) fail(`${name} is not contiguous`);
      expected *= t.shape[i] as number;
    }
    const raw = entries.get(`${prefix}data/${t.storage.key}`);
    if (!raw) fail(`${name}: storage ${t.storage.key} is missing`);
    if (t.offset < 0 || t.offset + numel > t.storage.numel || t.storage.numel * 4 !== raw!.length) {
      fail(`${name}: storage out of range`);
    }
    const data = new Float32Array(numel);
    new Uint8Array(data.buffer).set(raw!.subarray(t.offset * 4, (t.offset + numel) * 4));
    out.set(name, { shape: t.shape, data });
  }
  return out;
}
