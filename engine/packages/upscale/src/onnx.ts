// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright 2018-2022 BasicSR Authors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The network's layers follow BasicSR: basicsr/archs/rrdbnet_arch.py. The notices are in
// engine/notices/texts/basicsr.
//
// Writes RRDBNet (Real-ESRGAN's generator) as an ONNX model from its
// state dict: the same graph `torch.onnx.export(..., opset_version=17, dynamo=False)` makes, with a dynamic height and
// width. The bytes depend only on the weights, so the model built from the pinned checkpoint has a pinned SHA-256.
// Only the protobuf fields ONNX Runtime needs are written (ONNX's `onnx.proto`, proto2 field numbers).
import type { Tensor } from './pth.js';

// ---- Protobuf encoding -----------------------------------------------------------------------------------------

/** An encoded message as a list of chunks, so the 67 MB of weights are copied once, at the end. */
class Message {
  readonly chunks: Uint8Array[] = [];
  length = 0;

  private push(chunk: Uint8Array): this {
    this.chunks.push(chunk);
    this.length += chunk.length;
    return this;
  }

  private key(field: number, wire: number): this {
    return this.push(varint(field * 8 + wire));
  }

  int(field: number, value: number): this {
    return this.key(field, 0).push(varint(value));
  }

  float(field: number, value: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setFloat32(0, value, true);
    return this.key(field, 5).push(b);
  }

  bytes(field: number, value: Uint8Array): this {
    return this.key(field, 2).push(varint(value.length)).push(value);
  }

  string(field: number, value: string): this {
    return this.bytes(field, new TextEncoder().encode(value));
  }

  message(field: number, value: Message): this {
    this.key(field, 2).push(varint(value.length));
    for (const c of value.chunks) this.push(c);
    return this;
  }

  concat(): Uint8Array {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

function varint(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`varint ${value}`);
  const out: number[] = [];
  let v = value;
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
  return Uint8Array.from(out);
}

// ONNX enums
const FLOAT = 1;
const ATTR_FLOAT = 1;
const ATTR_INT = 2;
const ATTR_STRING = 3;
const ATTR_INTS = 7;

type Attr = number | string | number[] | { float: number };

function attribute(name: string, value: Attr): Message {
  const m = new Message().string(1, name);
  if (typeof value === 'string')
    return m.bytes(4, new TextEncoder().encode(value)).int(20, ATTR_STRING);
  if (typeof value === 'number') return m.int(3, value).int(20, ATTR_INT);
  if (Array.isArray(value)) {
    for (const v of value) m.int(8, v);
    return m.int(20, ATTR_INTS);
  }
  return m.float(2, value.float).int(20, ATTR_FLOAT);
}

function tensorProto(name: string, dims: readonly number[], data: Float32Array): Message {
  const m = new Message();
  for (const d of dims) m.int(1, d);
  m.int(2, FLOAT).string(8, name);
  return m.bytes(9, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
}

function valueInfo(name: string, dims: ReadonlyArray<number | string>): Message {
  const shape = new Message();
  for (const d of dims) {
    shape.message(1, typeof d === 'number' ? new Message().int(1, d) : new Message().string(2, d));
  }
  const tensorType = new Message().int(1, FLOAT).message(2, shape);
  return new Message().string(1, name).message(2, new Message().message(1, tensorType));
}

// ---- The graph ---------------------------------------------------------------------------------------------------

export interface RrdbnetShape {
  numFeat: number;
  numGrow: number;
  numBlock: number;
}

/** Real-ESRGAN x4plus. */
export const X4PLUS: RrdbnetShape = { numFeat: 64, numGrow: 32, numBlock: 23 };

/** The ONNX graph's input and output names (as the export names them). */
export const INPUT_NAME = 'input';
export const OUTPUT_NAME = 'output';

/**
 * The ONNX model of RRDBNet x4 for these weights (a state dict as `readCheckpoint` gives it). Throws when a weight
 * is missing or has the wrong shape, or when the dict holds a tensor the network does not use.
 */
export function buildRrdbnetOnnx(
  weights: Map<string, Tensor>,
  shape: RrdbnetShape = X4PLUS,
): Uint8Array {
  const { numFeat, numGrow, numBlock } = shape;
  const graph = new Message();
  const used = new Set<string>();
  const nodes: Message[] = [];
  let counter = 0;
  const fresh = (op: string) => `/${op}_${counter++}`;

  const initializer = (name: string, expected: number[]) => {
    const t = weights.get(name);
    if (!t) throw new Error(`weight ${name} is missing`);
    if (t.shape.length !== expected.length || t.shape.some((d, i) => d !== expected[i])) {
      throw new Error(
        `weight ${name} is [${t.shape.join(', ')}], expected [${expected.join(', ')}]`,
      );
    }
    used.add(name);
    graph.message(5, tensorProto(name, t.shape, t.data));
  };
  const node = (
    op: string,
    inputs: string[],
    attrs: Record<string, Attr> = {},
    out = fresh(op),
  ): string => {
    const m = new Message();
    for (const i of inputs) m.string(1, i);
    m.string(2, out).string(3, out).string(4, op);
    for (const [k, v] of Object.entries(attrs)) m.message(5, attribute(k, v));
    nodes.push(m);
    return out;
  };
  const conv = (prefix: string, x: string, cin: number, cout: number, out?: string): string => {
    initializer(`${prefix}.weight`, [cout, cin, 3, 3]);
    initializer(`${prefix}.bias`, [cout]);
    const attrs = {
      dilations: [1, 1],
      group: 1,
      kernel_shape: [3, 3],
      pads: [1, 1, 1, 1],
      strides: [1, 1],
    };
    return node('Conv', [x, `${prefix}.weight`, `${prefix}.bias`], attrs, out);
  };
  const lrelu = (x: string) => node('LeakyRelu', [x], { alpha: { float: 0.2 } });
  const cat = (xs: string[]) => node('Concat', xs, { axis: 1 });
  const add = (a: string, b: string) => node('Add', [a, b]);
  const SCALE = 'scale_0.2';
  graph.message(5, tensorProto(SCALE, [], Float32Array.of(0.2)));
  const mul02 = (x: string) => node('Mul', [x, SCALE]);
  const UP = 'resize_scales';
  graph.message(5, tensorProto(UP, [4], Float32Array.of(1, 1, 2, 2)));
  const up2 = (x: string) =>
    node('Resize', [x, '', UP], {
      coordinate_transformation_mode: 'asymmetric',
      cubic_coeff_a: { float: -0.75 },
      mode: 'nearest',
      nearest_mode: 'floor',
    });

  const rdb = (prefix: string, x: string): string => {
    const x1 = lrelu(conv(`${prefix}.conv1`, x, numFeat, numGrow));
    const x2 = lrelu(conv(`${prefix}.conv2`, cat([x, x1]), numFeat + numGrow, numGrow));
    const x3 = lrelu(conv(`${prefix}.conv3`, cat([x, x1, x2]), numFeat + 2 * numGrow, numGrow));
    const x4 = lrelu(conv(`${prefix}.conv4`, cat([x, x1, x2, x3]), numFeat + 3 * numGrow, numGrow));
    const x5 = conv(`${prefix}.conv5`, cat([x, x1, x2, x3, x4]), numFeat + 4 * numGrow, numFeat);
    return add(mul02(x5), x);
  };

  const feat = conv('conv_first', INPUT_NAME, 3, numFeat);
  let body = feat;
  for (let b = 0; b < numBlock; b++) {
    let out = body;
    for (const r of ['rdb1', 'rdb2', 'rdb3']) out = rdb(`body.${b}.${r}`, out);
    body = add(mul02(out), body);
  }
  let x = add(feat, conv('conv_body', body, numFeat, numFeat));
  x = lrelu(conv('conv_up1', up2(x), numFeat, numFeat));
  x = lrelu(conv('conv_up2', up2(x), numFeat, numFeat));
  conv('conv_last', lrelu(conv('conv_hr', x, numFeat, numFeat)), numFeat, 3, OUTPUT_NAME);

  const extra = [...weights.keys()].filter((k) => !used.has(k));
  if (extra.length)
    throw new Error(`the checkpoint has weights the network does not use: ${extra[0]}`);
  for (const n of nodes) graph.message(1, n);
  graph.string(2, 'rrdbnet_x4');
  graph.message(11, valueInfo(INPUT_NAME, [1, 3, 'height', 'width']));
  graph.message(12, valueInfo(OUTPUT_NAME, [1, 3, 'out_height', 'out_width']));

  const model = new Message()
    .int(1, 8) // ir_version
    .string(2, 'imageprep')
    .message(7, graph)
    .message(8, new Message().string(1, '').int(2, 17));
  return model.concat();
}
