// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A stand-in `upscale` worker for the host's failure paths, chosen by the model file's name: `crash.onnx` dies,
// `slowcrash.onnx` dies after 700 ms, `hang.onnx` never answers, `fail.onnx` throws, `bad.onnx` answers with the wrong
// size, `oversize.onnx` and `dir.onnx` leave a wrong output file, `lie.onnx` answers with text the host did not ask
// for, `unusable.onnx` says the model cannot be used. A Lanczos request (no model) writes a gray output of the right
// size, as the real worker would (a request for a 1500 px wide input also claims the model is unusable: it must not count).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { serveWorker } from '@imageprep/procs';
import { REASONS } from '../../src/estimate.js';

serveWorker(async (payload) => {
  const op = payload as { op?: string; model?: { file: string } };
  if (op.op === 'calibrate') {
    const which = path.basename(op.model!.file);
    if (which === 'reason.onnx') return { status: 'skipped', reason: 'free text from the worker' };
    if (which === 'provider.onnx')
      return { status: 'success', seconds_per_tile: 1, provider: 'coreml' };
    return { status: 'success', seconds_per_tile: 1, provider: 'cpu' };
  }
  const p = payload as {
    folder: string;
    output: string;
    width: number;
    height: number;
    channels: number;
    scale: number;
    model: { file: string } | null;
    reason_code?: string;
    reason?: string;
  };
  const name = p.model ? path.basename(p.model.file) : '';
  if (name === 'crash.onnx') process.exit(3);
  if (name === 'slowcrash.onnx') {
    await new Promise((resolve) => setTimeout(resolve, 700));
    process.exit(3);
  }
  if (name === 'hang.onnx') await new Promise(() => undefined);
  if (name === 'fail.onnx') throw new Error('boom');
  const w = p.width * p.scale;
  const h = p.height * p.scale;
  const size = w * h * p.channels;
  const out = path.join(p.folder, p.output);
  const model = {
    width: w,
    height: h,
    channels: p.channels,
    backend: 'realesrgan',
    tiles: 1,
    provider: 'cpu',
  };
  if (name === 'bad.onnx') return { ...model, width: w + 1 };
  const replies: Record<string, Record<string, unknown>> = {
    'tiles.onnx': { tiles: 2 },
    'provider.onnx': { provider: 'coreml' },
    'fallback-forged.onnx': { provider: 'cpu', provider_fallback: 'free text from the worker' },
    'fallback-missing.onnx': { provider: 'cpu' },
    'fallback-other.onnx': { provider: 'cpu', provider_fallback: 'dml did not open the model: x' },
    'fallback-spare.onnx': { provider: 'cpu', provider_fallback: 'coreml failed on a tile: x' },
    'fallback-dirty.onnx': {
      provider: 'cpu',
      provider_fallback:
        'coreml did not open the model: bad\u001b[31m\nred\u2028' + 'x'.repeat(400),
    },
  };
  const odd = replies[name];
  if (odd) {
    writeFileSync(out, new Uint8Array(size).fill(128));
    return { ...model, ...odd };
  }
  if (name === 'oversize.onnx') {
    writeFileSync(out, new Uint8Array(size + 1));
    return model;
  }
  if (name === 'dir.onnx') {
    mkdirSync(out);
    return model;
  }
  if (name === 'lie.onnx') {
    writeFileSync(out, new Uint8Array(size));
    return {
      ...model,
      backend: 'lanczos',
      reason_code: 'model_failed',
      reason: 'free text from the worker',
    };
  }
  if (name === 'unusable.onnx') {
    writeFileSync(out, new Uint8Array(size));
    return {
      ...model,
      backend: 'lanczos',
      reason_code: 'model_missing',
      reason: REASONS.model_unloadable,
      model_unusable: true,
    };
  }
  writeFileSync(out, new Uint8Array(size).fill(128));
  return {
    width: w,
    height: h,
    channels: p.channels,
    backend: 'lanczos',
    reason_code: p.reason_code,
    reason: p.reason,
    ...(p.width === 1500 ? { model_unusable: true } : {}),
  };
});
