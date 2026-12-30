// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A small, bounded reader for what a golden's metadata check compares: format, size, the ICC profile and the EXIF
// tags of JPEG, PNG and WebP. It is the harness's own, so both sides of a comparison are read by the same code.
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { sniffFormat, type ImageFormat } from './image.js';

export interface ImageMetadata {
  format: ImageFormat;
  width: number | null;
  height: number | null;
  /** SHA-256 and size of the ICC profile, or null. */
  icc: { sha256: string; size: number } | null;
  /** `IFD0.0x010f`-style keys to values; null when there is no EXIF block. */
  exif: Record<string, string | number | number[]> | null;
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

interface Found {
  width: number | null;
  height: number | null;
  icc: Uint8Array | null;
  tiff: Uint8Array | null;
}

function ascii(b: Uint8Array, at: number, n: number): string {
  return String.fromCharCode(...b.subarray(at, at + n));
}

function readJpeg(b: Uint8Array): Found {
  const found: Found = { width: null, height: null, icc: null, tiff: null };
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const chunks: [number, Uint8Array][] = [];
  let at = 2;
  while (at + 4 <= b.length && b[at] === 0xff) {
    const marker = b[at + 1]!;
    if (marker === 0xda || marker === 0xd9) break;
    const length = view.getUint16(at + 2);
    const body = b.subarray(at + 4, at + 2 + length);
    if (marker === 0xe1 && ascii(body, 0, 6) === 'Exif\0\0' && !found.tiff)
      found.tiff = body.subarray(6);
    if (marker === 0xe2 && ascii(body, 0, 12) === 'ICC_PROFILE\0')
      chunks.push([body[12]!, body.subarray(14)]);
    if (marker >= 0xc0 && marker <= 0xc2 && body.length >= 5) {
      found.height = (body[1]! << 8) | body[2]!;
      found.width = (body[3]! << 8) | body[4]!;
    }
    at += 2 + length;
  }
  if (chunks.length) {
    chunks.sort((x, y) => x[0] - y[0]);
    found.icc = Buffer.concat(chunks.map(([, c]) => c));
  }
  return found;
}

function readPng(b: Uint8Array): Found {
  const found: Found = { width: null, height: null, icc: null, tiff: null };
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 8;
  while (at + 8 <= b.length) {
    const length = view.getUint32(at);
    const type = ascii(b, at + 4, 4);
    const body = b.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      found.width = view.getUint32(at + 8);
      found.height = view.getUint32(at + 12);
    } else if (type === 'iCCP') {
      const nul = body.indexOf(0);
      found.icc = inflateSync(body.subarray(nul + 2));
    } else if (type === 'eXIf') found.tiff = body;
    else if (type === 'IDAT') break;
    at += 12 + length;
  }
  return found;
}

function readWebp(b: Uint8Array): Found {
  const found: Found = { width: null, height: null, icc: null, tiff: null };
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 12;
  while (at + 8 <= b.length) {
    const type = ascii(b, at, 4);
    const length = view.getUint32(at + 4, true);
    const body = b.subarray(at + 8, at + 8 + length);
    if (type === 'VP8X' && body.length >= 10) {
      found.width = 1 + (body[4]! | (body[5]! << 8) | (body[6]! << 16));
      found.height = 1 + (body[7]! | (body[8]! << 8) | (body[9]! << 16));
    } else if (type === 'VP8 ' && body.length >= 10 && found.width === null) {
      found.width = (body[6]! | (body[7]! << 8)) & 0x3fff;
      found.height = (body[8]! | (body[9]! << 8)) & 0x3fff;
    } else if (type === 'VP8L' && body.length >= 5 && found.width === null) {
      const bits = body[1]! | (body[2]! << 8) | (body[3]! << 16) | (body[4]! << 24);
      found.width = 1 + (bits & 0x3fff);
      found.height = 1 + ((bits >> 14) & 0x3fff);
    } else if (type === 'ICCP') found.icc = body;
    else if (type === 'EXIF') found.tiff = body.subarray(ascii(body, 0, 6) === 'Exif\0\0' ? 6 : 0);
    at += 8 + length + (length % 2);
  }
  return found;
}

const TYPE_SIZE: Record<number, number> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
};

/** Tags of IFD0, the Exif IFD and the GPS IFD of a TIFF block, by `IFD.0xTAG`. Bounded: 512 entries per IFD. */
export function parseTiff(t: Uint8Array): Record<string, string | number | number[]> {
  const out: Record<string, string | number | number[]> = {};
  if (t.length < 8) return out;
  const little = ascii(t, 0, 2) === 'II';
  const view = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const u16 = (o: number) => view.getUint16(o, little);
  const u32 = (o: number) => view.getUint32(o, little);
  const visit = (name: string, offset: number, depth: number) => {
    if (offset + 2 > t.length || depth > 2) return;
    const count = Math.min(u16(offset), 512);
    for (let i = 0; i < count; i++) {
      const e = offset + 2 + i * 12;
      if (e + 12 > t.length) return;
      const tag = u16(e);
      const type = u16(e + 2);
      const n = u32(e + 4);
      const size = (TYPE_SIZE[type] ?? 1) * n;
      const at = size <= 4 ? e + 8 : u32(e + 8);
      if (size > t.length || at + size > t.length) continue;
      if (tag === 0x8769 || tag === 0x8825) {
        visit(tag === 0x8769 ? 'Exif' : 'GPS', u32(e + 8), depth + 1);
        continue;
      }
      const key = `${name}.0x${tag.toString(16).padStart(4, '0')}`;
      if (type === 2) out[key] = ascii(t, at, n).replace(/\0+$/, '');
      else if (type === 7 || type === 1 || type === 6)
        out[key] = Buffer.from(t.subarray(at, at + size)).toString('hex');
      else {
        const values: number[] = [];
        for (let k = 0; k < n && k < 64; k++) {
          if (type === 3) values.push(u16(at + k * 2));
          else if (type === 4) values.push(u32(at + k * 4));
          else if (type === 9) values.push(view.getInt32(at + k * 4, little));
          else if (type === 5 || type === 10) {
            const num = type === 5 ? u32(at + k * 8) : view.getInt32(at + k * 8, little);
            const den = u32(at + k * 8 + 4);
            values.push(den ? num / den : 0);
          } else values.push(u16(at + k * 2));
        }
        out[key] = values.length === 1 ? values[0]! : values;
      }
    }
  };
  visit('IFD0', u32(4), 0);
  return out;
}

export function readMetadata(bytes: Uint8Array): ImageMetadata {
  const format = sniffFormat(bytes);
  const found =
    format === 'jpeg'
      ? readJpeg(bytes)
      : format === 'png'
        ? readPng(bytes)
        : format === 'webp'
          ? readWebp(bytes)
          : { width: null, height: null, icc: null, tiff: null };
  return {
    format,
    width: found.width,
    height: found.height,
    icc: found.icc ? { sha256: sha(found.icc), size: found.icc.length } : null,
    exif: found.tiff ? parseTiff(found.tiff) : null,
  };
}
