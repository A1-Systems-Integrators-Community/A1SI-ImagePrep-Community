// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A deliberately naive decoder, the stand-in for a library that trusts a file: the hostile suite proves the limits
// around it. A real decoder plugs its own entry into the suite instead.
import { randomFillSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { serveWorker } from '../../src/index.js';

/**
 * A decoder works on what it holds for a while; a cap that is only sampled needs the memory to still be there. The
 * hold outlasts the 1 s budget of the no-admission run, so a missed sample is still stopped (by the budget) rather than
 * counted as a decode that got through.
 */
const HOLD_MS = 1500;

function work(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end);
}

/** Allocates and touches `bytes` in 16 MiB steps, so a memory cap ends it early rather than after the whole thing. */
function allocate(bytes: number): number {
  const keep: Buffer[] = [];
  let total = 0;
  while (total < bytes) {
    keep.push(randomFillSync(Buffer.allocUnsafe(16 << 20)));
    total += 16 << 20;
  }
  return keep.length;
}

serveWorker((raw) => {
  const { op, path } = raw as { op: string; path: string };
  const data = readFileSync(path);
  if (op === 'png') {
    // IHDR, then every IDAT chunk's data inflated in one go: no output limit.
    const idat: Buffer[] = [];
    for (let at = 8; at + 12 <= data.length;) {
      const length = data.readUInt32BE(at);
      if (data.toString('latin1', at + 4, at + 8) === 'IDAT')
        idat.push(data.subarray(at + 8, at + 8 + length));
      at += 12 + length;
    }
    const rows = data.readUInt32BE(20);
    const width = data.readUInt32BE(16);
    // a decoder that believes the header allocates what it says first
    if (rows * width > 2 ** 32) return Buffer.alloc(rows * width).length;
    const raw = inflateSync(Buffer.concat(idat));
    // widen to 16 bits, as a decoder does: a second buffer twice the size
    const wide = Buffer.allocUnsafe(raw.length * 2);
    for (let at = 0; at < wide.length; at += 16 << 20) {
      randomFillSync(wide, at, Math.min(16 << 20, wide.length - at));
    }
    work(HOLD_MS);
    return wide.length;
  }
  if (op === 'tiff') {
    const little = data.toString('latin1', 0, 2) === 'II';
    const u32 = (at: number) => (little ? data.readUInt32LE(at) : data.readUInt32BE(at));
    const u16 = (at: number) => (little ? data.readUInt16LE(at) : data.readUInt16BE(at));
    const ifd = u32(4);
    const count = u16(ifd);
    let width = 0;
    let height = 0;
    for (let i = 0; i < count; i += 1) {
      const entry = ifd + 2 + i * 12;
      if (u16(entry) === 256) width = u32(entry + 8);
      if (u16(entry) === 257) height = u32(entry + 8);
    }
    // the whole picture at once: 16 bits a sample
    const chunks = allocate(width * height * 2);
    work(HOLD_MS);
    return chunks;
  }
  if (op === 'spin') {
    // a parse that takes as long as the file says (a time bomb): "SPIN <ms>"
    const ms = Number(/SPIN (\d+)/.exec(data.toString('latin1', 0, 128))?.[1] ?? 0);
    const end = Date.now() + ms;
    while (Date.now() < end);
    return ms;
  }
  throw new Error('unknown op');
});
