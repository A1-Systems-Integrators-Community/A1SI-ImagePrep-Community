// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * A header probe: format and claimed size without decoding anything, from a `ByteSource` (a file read at offsets, or a
 * buffer). Structure that lives far into a file is reached by positional reads, never by reading the file: a TIFF's
 * first IFD can follow its strips. Every walk is bounded (hops, bytes per read), and no number in a file sizes an
 * allocation beyond `MAX_READ`. It runs in the `parse` worker, not in the host.
 *
 * The formats that are decoded: JPEG, PNG, WebP, AVIF, TIFF.
 */
import { fstatSync, readSync } from 'node:fs';

/** The head every probe reads first, and the size of one read buffer. */
export const PROBE_BYTES = 256 * 1024;
const HEAD = 64 * 1024;
const MAX_HOPS = 1024;
const MAX_TAGS = 512;
/** The largest single read. */
export const MAX_READ = 32 * 1024 * 1024;

export type ProbeFormat = 'png' | 'jpeg' | 'webp' | 'avif' | 'tiff';

export interface HeaderInfo {
  format: ProbeFormat;
  width: number;
  height: number;
}

export class HeaderError extends Error {}

function fail(message: string): never {
  throw new HeaderError(message);
}

export interface ByteSource {
  readonly size: number;
  /** Up to `length` bytes at `offset` (fewer at the end of the source); a read past `MAX_READ` or the start fails. */
  read(offset: number, length: number): Uint8Array;
}

function checked(size: number, offset: number, length: number): number {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0) {
    fail('a read outside the file');
  }
  if (length > MAX_READ) fail('a read too large');
  return Math.max(0, Math.min(length, size - offset));
}

export function bufferSource(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.length,
    read: (offset, length) =>
      bytes.subarray(offset, offset + checked(bytes.length, offset, length)),
  };
}

/** A file read at offsets through an open descriptor (the caller closes it). */
export function fdSource(fd: number): ByteSource {
  const size = fstatSync(fd).size;
  return {
    size,
    read(offset, length) {
      const wanted = checked(size, offset, length);
      const buffer = Buffer.alloc(wanted);
      let done = 0;
      while (done < wanted) {
        const got = readSync(fd, buffer, done, wanted - done, offset + done);
        if (got === 0) break;
        done += got;
      }
      return buffer.subarray(0, done);
    },
  };
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function need(bytes: Uint8Array, end: number): void {
  if (end > bytes.length) fail('truncated header');
}

function ascii(bytes: Uint8Array, start: number, text: string): boolean {
  for (let i = 0; i < text.length; i += 1)
    if (bytes[start + i] !== text.charCodeAt(i)) return false;
  return true;
}

function png(head: Uint8Array): HeaderInfo {
  need(head, 24);
  const v = view(head);
  if (v.getUint32(12) !== 0x49484452) fail('PNG without IHDR');
  return { format: 'png', width: v.getUint32(16), height: v.getUint32(20) };
}

function jpeg(src: ByteSource): HeaderInfo {
  let at = 2;
  for (let hops = 0; hops < MAX_HOPS; hops += 1) {
    const head = src.read(at, 4);
    need(head, 4);
    if (head[0] !== 0xff) fail('JPEG marker expected');
    const marker = head[1] as number;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) fail('JPEG without a frame header');
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const frame = src.read(at, 9);
      need(frame, 9);
      const v = view(frame);
      return { format: 'jpeg', height: v.getUint16(5), width: v.getUint16(7) };
    }
    at += 2 + view(head).getUint16(2);
  }
  return fail('JPEG frame header not found');
}

function webp(head: Uint8Array): HeaderInfo {
  need(head, 30);
  const v = view(head);
  if (ascii(head, 12, 'VP8X')) {
    const width = 1 + (v.getUint8(24) | (v.getUint8(25) << 8) | (v.getUint8(26) << 16));
    const height = 1 + (v.getUint8(27) | (v.getUint8(28) << 8) | (v.getUint8(29) << 16));
    return { format: 'webp', width, height };
  }
  if (ascii(head, 12, 'VP8L')) {
    const bits = v.getUint32(21, true);
    return { format: 'webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (ascii(head, 12, 'VP8 ')) {
    return {
      format: 'webp',
      width: v.getUint16(26, true) & 0x3fff,
      height: v.getUint16(28, true) & 0x3fff,
    };
  }
  return fail('unknown WebP chunk');
}

export interface Box {
  type: string;
  /** Start of the payload, and the end of the box. */
  body: number;
  end: number;
}

/** Hops left for one whole walk, shared by its nested levels (a cap per level alone multiplies). */
export interface Hops {
  left: number;
}

/** The ISO base media boxes between `start` and `end`, by hops over their sizes (a box is never read whole). */
export function* boxes(
  src: ByteSource,
  start: number,
  end: number,
  hops: Hops = { left: MAX_HOPS },
): Generator<Box> {
  let at = start;
  while (at + 8 <= end) {
    if (hops.left-- <= 0) fail('too many boxes');
    const head = src.read(at, 16);
    need(head, 8);
    const v = view(head);
    let size = v.getUint32(0);
    let body = at + 8;
    if (size === 1) {
      need(head, 16);
      const big = v.getBigUint64(8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) fail('a box too large');
      size = Number(big);
      body = at + 16;
    } else if (size === 0) size = end - at;
    if (size < body - at) fail('bad box size');
    yield {
      type: String.fromCharCode(...head.subarray(4, 8)),
      body,
      end: Math.min(at + size, end),
    };
    at += size;
  }
}

function avif(src: ByteSource): HeaderInfo {
  const hops: Hops = { left: MAX_HOPS };
  for (const meta of boxes(src, 0, src.size, hops)) {
    if (meta.type !== 'meta') continue;
    for (const iprp of boxes(src, meta.body + 4, meta.end, hops)) {
      if (iprp.type !== 'iprp') continue;
      for (const ipco of boxes(src, iprp.body, iprp.end, hops)) {
        if (ipco.type !== 'ipco') continue;
        for (const ispe of boxes(src, ipco.body, ipco.end, hops)) {
          if (ispe.type !== 'ispe') continue;
          const data = src.read(ispe.body, 12);
          need(data, 12);
          return {
            format: 'avif',
            width: view(data).getUint32(4),
            height: view(data).getUint32(8),
          };
        }
      }
    }
  }
  return fail('AVIF without a size');
}

/** The first IFD's ImageWidth and ImageLength, wherever the IFD is. */
function tiff(src: ByteSource, head: Uint8Array): HeaderInfo {
  need(head, 8);
  const h = view(head);
  const little = h.getUint16(0) === 0x4949;
  if (h.getUint16(2, little) !== 42) fail('not a TIFF');
  const ifd = h.getUint32(4, little);
  const count = src.read(ifd, 2);
  need(count, 2);
  const entries = Math.min(view(count).getUint16(0, little), MAX_TAGS);
  const table = src.read(ifd + 2, entries * 12);
  need(table, entries * 12);
  const t = view(table);
  let width = 0;
  let height = 0;
  for (let i = 0; i < entries; i += 1) {
    const tag = t.getUint16(i * 12, little);
    if (tag !== 256 && tag !== 257) continue;
    const kind = t.getUint16(i * 12 + 2, little);
    const value =
      kind === 3
        ? t.getUint16(i * 12 + 8, little)
        : kind === 4
          ? t.getUint32(i * 12 + 8, little)
          : fail('odd tag type');
    if (tag === 256) width = value;
    else height = value;
  }
  if (!width || !height) fail('TIFF without a size');
  return { format: 'tiff', width, height };
}

/** The format and claimed size, or a `HeaderError` (truncated, unknown, odd): a refusal, never a crash. */
export function probeSource(src: ByteSource): HeaderInfo {
  const head = src.read(0, HEAD);
  try {
    if (head.length >= 8 && ascii(head, 1, 'PNG')) return png(head);
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8) return jpeg(src);
    if (ascii(head, 0, 'RIFF') && ascii(head, 8, 'WEBP')) return webp(head);
    if (ascii(head, 4, 'ftyp')) return avif(src);
    if (ascii(head, 0, 'II') || ascii(head, 0, 'MM')) return tiff(src, head);
  } catch (error) {
    if (error instanceof RangeError) fail('truncated header');
    throw error;
  }
  return fail('unknown format');
}

export function probeHeader(bytes: Uint8Array): HeaderInfo {
  return probeSource(bufferSource(bytes));
}
