// SPDX-License-Identifier: Apache-2.0 AND MIT-CMU
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (c) 1997-2009 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright (c) 1996 by Fredrik Lundh
// SPDX-FileCopyrightText: Copyright © 1997-2011 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright © 1995-2011 by Fredrik Lundh and contributors
// SPDX-FileCopyrightText: Copyright © 2010 by Jeffrey 'Alex' Clark and contributors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Follows Pillow 13.0.0: src/PIL/PngImagePlugin.py. The notices are in engine/notices/texts/pillow.
//
// PNG: the values of the metadata chunks (eXIf, the text chunks).
import { constants, inflateSync } from 'node:zlib';

/** The cap on one decompressed text chunk. */
export const PNG_MAX_TEXT_CHUNK = 1024 * 1024;
/** The most the text chunks of a file may hold together, inflated. */
export const PNG_MAX_TEXT_MEMORY = 64 * PNG_MAX_TEXT_CHUNK;

const EXIF_HEADER = Uint8Array.from([0x45, 0x78, 0x69, 0x66, 0, 0]);
/** Chunk types as big-endian numbers. */
const fourcc = (s: string) => Buffer.from(s, 'latin1').readUInt32BE(0);
const T_IEND = fourcc('IEND');
const T_IDAT = fourcc('IDAT');
const T_EXIF = fourcc('eXIf');
const T_TEXT = fourcc('tEXt');
const T_ZTXT = fourcc('zTXt');
const T_ITXT = fourcc('iTXt');
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A metadata value: bytes for `exif` from eXIf or a tEXt `exif`, else text. */
export type PngInfoValue = Uint8Array | string;

export interface PngMetadata {
  /** `info["exif"]`: bytes, or text when a zTXt or iTXt chunk named `exif` wrote it last. */
  exif: PngInfoValue | null;
  /** `info["Raw profile type exif"]` (ImageMagick). */
  rawProfile: string | null;
  /** `info["XML:com.adobe.xmp"]`: an iTXt packet that decoded as UTF-8. */
  xmpText: string | null;
  /** `info["xmp"]`: the iTXt packet's bytes. */
  xmp: Uint8Array | null;
}

const latin1 = (data: Uint8Array) => Buffer.from(data).toString('latin1');
const utf8Strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function inflateCapped(data: Uint8Array): Uint8Array | 'too-large' | 'error' {
  try {
    // A truncated stream gives what it holds
    const out = inflateSync(data, {
      maxOutputLength: PNG_MAX_TEXT_CHUNK + 1,
      finishFlush: constants.Z_SYNC_FLUSH,
    });
    return out.length > PNG_MAX_TEXT_CHUNK ? 'too-large' : out;
  } catch (error) {
    return (error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? 'too-large' : 'error';
  }
}

function splitNul(data: Uint8Array): [Uint8Array, Uint8Array] | null {
  const at = data.indexOf(0);
  return at < 0 ? null : [data.subarray(0, at), data.subarray(at + 1)];
}

/** Whether `data` starts with the PNG signature. */
export function isPng(data: Uint8Array): boolean {
  return data.length >= 8 && SIGNATURE.every((b, i) => data[i] === b);
}

/**
 * The metadata of a PNG's chunks: before the first IDAT (the header: `wholeFile` false), or
 * through to IEND (the whole file, which the orientation is read from). The walk follows the chunk lengths
 * only (one pass, each chunk once, at most `PNG_MAX_TEXT_CHUNK` inflated per text chunk and `PNG_MAX_TEXT_MEMORY`
 * of text in all: this runs in the `parse` worker; CRCs are `pixels`' probe's business) and stops at a chunk that runs past
 * the end. A text chunk over either cap ends the walk: such a file is refused before it is
 * decoded.
 */
export function pngMetadata(data: Uint8Array, wholeFile = false): PngMetadata {
  const found: PngMetadata = { exif: null, rawProfile: null, xmpText: null, xmp: null };
  if (!isPng(data)) return found;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 8;
  let memory = 0;
  const text = (key: string, value: string) => {
    if (key === 'exif') found.exif = value;
    else if (key === 'Raw profile type exif') found.rawProfile = value;
    else if (key === 'XML:com.adobe.xmp') found.xmpText = value;
  };
  while (at + 8 <= data.length) {
    const length = view.getUint32(at);
    const type = view.getUint32(at + 4); // the four type bytes as a number: no string per chunk
    const start = at + 8;
    const end = start + length;
    if (end > data.length) break;
    const body = data.subarray(start, end);
    if (type === T_IEND || (type === T_IDAT && !wholeFile)) break;
    if (type === T_EXIF) {
      found.exif = Buffer.concat([EXIF_HEADER, body]);
    } else if (type === T_TEXT) {
      const [k, v] = splitNul(body) ?? [body, new Uint8Array(0)];
      if (k.length) {
        memory += v.length;
        if (memory > PNG_MAX_TEXT_MEMORY) break;
        if (latin1(k) === 'exif') found.exif = v.slice();
        else text(latin1(k), latin1(v));
      }
    } else if (type === T_ZTXT) {
      const [k, v] = splitNul(body) ?? [body, new Uint8Array(0)];
      if (v.length && v[0] !== 0) break; // an unknown compression method: the walk ends
      const inflated = v.length ? inflateCapped(v.subarray(1)) : new Uint8Array(0);
      if (inflated === 'too-large') break;
      // A failed stream may have inflated in full before failing (a bad checksum): it costs the cap
      memory += inflated === 'error' ? PNG_MAX_TEXT_CHUNK : inflated.length;
      if (memory > PNG_MAX_TEXT_MEMORY) break;
      if (k.length) text(latin1(k), inflated === 'error' ? '' : latin1(inflated));
    } else if (type === T_ITXT) {
      memory += itxt(body, found, PNG_MAX_TEXT_MEMORY - memory);
      if (memory > PNG_MAX_TEXT_MEMORY) break;
    }
    at = end + 4;
  }
  return found;
}

/** Reads one iTXt chunk and returns the bytes of its value; past `room` nothing is stored. */
function itxt(body: Uint8Array, found: PngMetadata, room: number): number {
  const first = splitNul(body);
  if (!first) return 0;
  const [k, rest] = first;
  if (rest.length < 2) return 0;
  const compressed = rest[0] !== 0;
  const method = rest[1];
  const second = splitNul(rest.subarray(2));
  if (!second) return 0;
  const third = splitNul(second[1]);
  if (!third) return 0;
  const [lang, tail] = [second[0], third];
  let value: Uint8Array = tail[1];
  if (compressed) {
    if (method !== 0) return 0;
    const inflated = inflateCapped(value);
    // Refused or failed, the work was done: count a whole chunk, so the walk stays bounded
    if (typeof inflated === 'string') return PNG_MAX_TEXT_CHUNK;
    value = inflated;
  }
  if (value.length > room) return value.length;
  const key = latin1(k);
  if (key === 'XML:com.adobe.xmp') found.xmp = value.slice();
  let decoded: string;
  try {
    utf8Strict.decode(lang);
    utf8Strict.decode(tail[0]);
    decoded = utf8Strict.decode(value);
  } catch {
    return value.length;
  }
  if (key === 'exif') found.exif = decoded;
  else if (key === 'Raw profile type exif') found.rawProfile = decoded;
  else if (key === 'XML:com.adobe.xmp') found.xmpText = decoded;
  return value.length;
}
