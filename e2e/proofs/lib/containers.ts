// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The parts of an image file, walked from its bytes: a PNG's and a WebP's chunks, a JPEG's segments.

export const ascii = (b: Buffer, from: number, to: number): string => b.toString('latin1', from, to);

export const isJpeg = (bytes: Buffer): boolean => bytes[0] === 0xff && bytes[1] === 0xd8;
export const isPng = (bytes: Buffer): boolean => ascii(bytes, 1, 4) === 'PNG';
export const isWebp = (bytes: Buffer): boolean => ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP';

export function pngChunks(bytes: Buffer): { type: string; data: Buffer }[] {
  const out: { type: string; data: Buffer }[] = [];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = ascii(bytes, at + 4, at + 8);
    out.push({ type, data: bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + length)) });
    at += 12 + length;
    if (type === 'IEND') break;
  }
  return out;
}

export function jpegSegments(bytes: Buffer): { marker: number; data: Buffer }[] {
  const out: { marker: number; data: Buffer }[] = [];
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1]!;
    if (marker === 0xda || marker === 0xd9) break;
    const length = bytes.readUInt16BE(at + 2);
    out.push({ marker, data: bytes.subarray(at + 4, at + 2 + length) });
    at += 2 + length;
  }
  return out;
}

export function riffChunks(bytes: Buffer): { type: string; data: Buffer }[] {
  const out: { type: string; data: Buffer }[] = [];
  let at = 12;
  while (at + 8 <= bytes.length) {
    const type = ascii(bytes, at, at + 4);
    const length = bytes.readUInt32LE(at + 4);
    out.push({ type, data: bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + length)) });
    at += 8 + length + (length % 2);
  }
  return out;
}
