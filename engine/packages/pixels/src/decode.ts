// SPDX-License-Identifier: Apache-2.0 AND MIT-CMU
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (c) 1997-2009 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright (c) 1996 by Fredrik Lundh
// SPDX-FileCopyrightText: Copyright (c) 1997-2005 by Secret Labs AB.
// SPDX-FileCopyrightText: Copyright (c) 1995-1997 by Fredrik Lundh.
// SPDX-FileCopyrightText: Copyright © 1997-2011 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright © 1995-2011 by Fredrik Lundh and contributors
// SPDX-FileCopyrightText: Copyright © 2010 by Jeffrey 'Alex' Clark and contributors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The limits on a PNG's text chunks and the CMYK formula follow Pillow 13.0.0: src/PIL/PngImagePlugin.py and
// src/libImaging/Convert.c. The notices are in engine/notices/texts/pillow.
//
// Probe and decode. `probe` reads only the header and
// refuses by format, size and dimensions before any pixel is decoded; `decode` brings the image into the mode the
// steps work in: 8 bits per channel, RGB or RGBA, in the job's working color space, upright. Every change comes back
// as a dict (`change`) the task records as an `input_mode_convert` history row: nothing converts silently.
import { constants as zlibConstants, crc32, inflateSync } from 'node:zlib';
import sharp, { type Metadata, type Sharp } from 'sharp';
import type { Raster, SpaceName } from './types.js';
import { ImageSafetyError, StepError } from './types.js';
import { configureSharp, div255, makeRaster, rasterOf } from './raster.js';
import {
  SPACE_NAMES,
  SRGB,
  alreadyIn,
  contractSpace,
  iccDescription,
  profileBytes,
  profilePath,
  srgbToSpace,
} from './color.js';
import { getLimits, validateFileSize, validateImageDimensions } from './limits.js';
import { applyExifOrientation, validOrientation } from './orientation.js';
import { sourceOrientation } from '@imageprep/exif';
import { applyResize, planResize, resize as resizeRaster, type ResizeOptions } from './resize.js';

/** The only formats opened anywhere (`DECODE_FORMATS`); everything else is refused before its decoder parses a byte. */
export const DECODE_FORMATS = ['JPEG', 'PNG', 'WEBP', 'AVIF', 'TIFF'] as const;
export type DecodeFormat = 'jpeg' | 'png' | 'webp' | 'avif' | 'tiff';

export interface Probe {
  format: DecodeFormat;
  /** The stored size (EXIF orientation not applied). */
  width: number;
  height: number;
  /** The source's mode name: RGB, RGBA, L, LA, P, PA, CMYK, I;16 or F. */
  mode: string;
  bitDepth: 8 | 16 | 32;
  hasAlpha: boolean;
  /** The orientation the raster is turned by: from EXIF, a PNG raw profile or XMP; the decoder's for TIFF and AVIF. */
  orientation: number;
  /** What libvips reads (EXIF only): a fused decode or `autoOrient` is right only when it equals `orientation`. */
  decoderOrientation: number;
  icc: Uint8Array | null;
}

/** The refusal for a file no allowed decoder reads. */
export const NOT_AN_IMAGE = 'File is not a valid image.';

/** What libvips reports as `format` for each format the magic bytes can name. */
const LOADER_NAMES: Readonly<Record<DecodeFormat, string>> = {
  jpeg: 'jpeg',
  png: 'png',
  webp: 'webp',
  tiff: 'tiff',
  avif: 'heif',
};

/** The format a file's first bytes name, or null. */
export function sniff(b: Uint8Array): DecodeFormat | null {
  const at = (i: number) => b[i] ?? -1;
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'jpeg';
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'png';
  const ascii = (from: number, to: number) => Buffer.from(b.subarray(from, to)).toString('latin1');
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(4, 8) === 'ftyp' && ['avif', 'avis'].includes(ascii(8, 12))) return 'avif';
  const tiffLe = at(0) === 0x49 && at(1) === 0x49 && at(2) === 0x2a && at(3) === 0;
  const tiffBe = at(0) === 0x4d && at(1) === 0x4d && at(2) === 0 && at(3) === 0x2a;
  return tiffLe || tiffBe ? 'tiff' : null;
}

function modeOf(m: Metadata): string {
  const space = m.space ?? 'srgb';
  if (
    m.depth === 'float' ||
    m.depth === 'double' ||
    space === 'lab' ||
    space === 'xyz' ||
    space === 'scrgb'
  )
    return 'F';
  if (space === 'cmyk') return 'CMYK';
  const alpha = m.hasAlpha ?? false;
  if (space === 'b-w' || space === 'grey16' || m.channels === 1 || (m.channels === 2 && alpha)) {
    if (m.depth === 'ushort') return 'I;16';
    return m.channels === 2 && alpha ? 'LA' : 'L';
  }
  if (m.isPalette) return 'P';
  return alpha ? 'RGBA' : 'RGB';
}

/** The most one compressed PNG chunk (zTXt, iTXt, iCCP) may inflate to. */
export const PNG_MAX_TEXT_CHUNK = 1024 * 1024;
/** The most text all the text chunks of a file may hold together. */
export const PNG_MAX_TEXT_MEMORY = 64 * PNG_MAX_TEXT_CHUNK;

const TOO_LARGE = -1;
/** The bytes a zlib stream inflates to, as a length (a truncated stream gives what it has), `TOO_LARGE` past
 *  `PNG_MAX_TEXT_CHUNK`, or null for a corrupt stream (which every caller ignores). Never inflates more than the
 *  cap. */
function inflatedLength(data: Uint8Array, keep = false): { n: number; bytes?: Buffer } | null {
  try {
    const bytes = inflateSync(data, {
      maxOutputLength: PNG_MAX_TEXT_CHUNK,
      finishFlush: zlibConstants.Z_SYNC_FLUSH,
    });
    return keep ? { n: bytes.length, bytes } : { n: bytes.length };
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') return { n: TOO_LARGE };
    return null;
  }
}

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
/** The code points of strictly decoded UTF-8, or null for bytes that are not UTF-8. */
function utf8CodePoints(bytes: Uint8Array): number | null {
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch {
    return null;
  }
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0xdc00 || c > 0xdfff) n++;
  }
  return n;
}

const nul = (d: Uint8Array, from = 0): number => d.indexOf(0, from);

/**
 * What one ancillary chunk (tEXt, zTXt, iTXt, iCCP) costs: the text length it adds to the file's text total, or
 * `TOO_LARGE` for a chunk that is refused (a stream past `PNG_MAX_TEXT_CHUNK`, an unknown compression method, an iCCP
 * too short to hold its method).
 */
function pillowChunkCost(type: string, s: Uint8Array): number {
  if (type === 'tEXt') {
    const i = nul(s);
    if (i <= 0) return 0; // no key: nothing stored
    return s.length - i - 1; // latin-1: one character a byte
  }
  if (type === 'zTXt') {
    const i = nul(s);
    const v = i < 0 ? new Uint8Array(0) : s.subarray(i + 1);
    if (v.length > 0 && v[0] !== 0) return TOO_LARGE; // "Unknown compression method"
    const out = inflatedLength(v.subarray(1));
    if (out?.n === TOO_LARGE) return TOO_LARGE;
    return i > 0 ? (out?.n ?? 0) : 0; // counted only under a key
  }
  if (type === 'iCCP') {
    const i = nul(s);
    if (s.length < i + 2) return TOO_LARGE; // IndexError
    if (s[i + 1] !== 0) return TOO_LARGE;
    return inflatedLength(s.subarray(i + 2))?.n === TOO_LARGE ? TOO_LARGE : 0;
  }
  if (type === 'iTXt') {
    const k = nul(s);
    if (k < 0) return 0;
    const r = s.subarray(k + 1);
    if (r.length < 2) return 0;
    const [cf, cm] = [r[0]!, r[1]!];
    const rest = r.subarray(2);
    const l = nul(rest);
    const tk = l < 0 ? -1 : nul(rest, l + 1);
    if (tk < 0) return 0; // fewer than three parts: ignored
    let v: Uint8Array = rest.subarray(tk + 1);
    if (cf !== 0) {
      if (cm !== 0) return 0;
      const out = inflatedLength(v, true);
      if (out?.n === TOO_LARGE) return TOO_LARGE;
      if (!out) return 0;
      v = out.bytes!;
    }
    if (utf8CodePoints(rest.subarray(0, l)) === null) return 0;
    if (utf8CodePoints(rest.subarray(l + 1, tk)) === null) return 0;
    return utf8CodePoints(v) ?? 0;
  }
  return 0;
}

/**
 * The PNG chunk checks that libvips (at `failOn: 'truncated'`) does not make, so a damaged or oversized file is
 * refused before the decode:
 * - Every chunk before the first IDAT is read whole and its CRC checked ("broken PNG file"), and a chunk
 *   type must be four word characters. IDAT's CRCs and the chunks after it are not checked.
 * - The text limits, before IDAT and after it: a zTXt, compressed iTXt or iCCP that inflates
 *   past 1 MiB, an unknown compression method in zTXt or iCCP, and more than 64 MiB of text values in all.
 * The walk after IDAT stops at IEND, a chunk past the end or a bad type. Inflation is capped at 1 MiB a chunk; a file
 * of many small capped streams costs up to that each (the worker's time budget bounds it).
 */
export function pngHeaderIntact(d: Uint8Array): boolean {
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const word = (c: number) =>
    (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
  let at = 8;
  let seenIdat = false;
  let memory = 0;
  while (at + 8 <= d.length) {
    const length = view.getUint32(at);
    const typed = [4, 5, 6, 7].every((k) => word(d[at + k]!));
    if (!typed) {
      if (seenIdat) break;
      return false;
    }
    const type = String.fromCharCode(d[at + 4]!, d[at + 5]!, d[at + 6]!, d[at + 7]!);
    const end = at + 8 + length;
    if (type === 'IDAT') {
      seenIdat = true;
      if (end + 4 > d.length) break; // the decoder reports a truncated image
      at = end + 4;
      continue;
    }
    if (end + 4 > d.length) {
      if (seenIdat) break;
      return false;
    }
    if (!seenIdat && crc32(d.subarray(at + 4, end)) !== view.getUint32(end)) return false;
    if (type === 'IEND') break;
    const cost = pillowChunkCost(type, d.subarray(at + 8, end));
    if (cost === TOO_LARGE) return false;
    memory += cost;
    if (memory > PNG_MAX_TEXT_MEMORY) return false;
    at = end + 4;
  }
  return seenIdat;
}

/**
 * Read the header: format, size, mode, profile and orientation. Refuses a file past the size limit, an unknown
 * format, or a header that declares a size past the limits ("refused before decoding"), without decoding a pixel.
 */
export async function probe(
  input: Uint8Array,
  maxFileBytes = getLimits().maxFileBytes,
): Promise<Probe> {
  configureSharp();
  validateFileSize(input.byteLength, maxFileBytes);
  const format = sniff(input);
  if (!format) throw new ImageSafetyError(NOT_AN_IMAGE, 'invalid_image');
  if (format === 'png' && !pngHeaderIntact(input))
    throw new ImageSafetyError(NOT_AN_IMAGE, 'invalid_image');
  let m: Metadata;
  try {
    // Header only. Only the five loaders `configureSharp` leaves open can answer
    m = await sharp(Buffer.from(input.buffer, input.byteOffset, input.byteLength), {
      failOn: DECODE_FAIL_ON,
      limitInputPixels: false,
    }).metadata();
  } catch {
    throw new ImageSafetyError(NOT_AN_IMAGE, 'invalid_image');
  }
  // The loader libvips chose must be the one the magic bytes named (a polyglot is refused). An AVIF is only ever
  // the `avif`/`avis` brand, and libvips takes the compression from that brand: AV1
  if (m.format !== LOADER_NAMES[format]) {
    throw new ImageSafetyError(NOT_AN_IMAGE, 'invalid_image');
  }
  const width = m.width ?? 0;
  const height = m.height ?? 0;
  try {
    validateImageDimensions(width, height);
  } catch (error) {
    if (error instanceof ImageSafetyError) {
      throw new ImageSafetyError(
        `The source image is refused before decoding: ${error.message}`,
        'refused_before_decoding',
      );
    }
    throw error;
  }
  return {
    format,
    width,
    height,
    mode: modeOf(m),
    bitDepth: m.depth === 'ushort' ? 16 : m.depth === 'uchar' ? 8 : 32,
    hasAlpha: m.hasAlpha ?? false,
    orientation: sourceOrientation(input) ?? validOrientation(m.orientation),
    decoderOrientation: validOrientation(m.orientation),
    icc: m.icc ? new Uint8Array(m.icc) : null,
  };
}

/** What an input-mode change looks like in history (`from_mode`, `to_mode`, `icc_from`, ...). */
export type InputChange = Record<string, unknown>;

export interface Decoded {
  raster: Raster;
  /** The `input_mode_convert` row's parameters, or null when nothing changed. */
  change: InputChange | null;
  format: DecodeFormat;
  /** The EXIF orientation the source had (1 to 8); the raster is already upright. */
  orientation: number;
  /** Whether history gets an `exif_orientation` row (not a TIFF, which is turned as it is loaded). */
  recordOrientation: boolean;
  sourceMode: string;
}

/** CMYK to RGB without a profile: `r = nk - c * nk / 255`, the division rounded as `div255` does, `nk = 255 - k`. */
export function cmykToRgb(cmyk: Uint8Array, width: number, height: number): Uint8Array {
  const n = width * height;
  const out = new Uint8Array(n * 3);
  for (let i = 0, s = 0, d = 0; i < n; i++, s += 4, d += 3) {
    const nk = 255 - cmyk[s + 3]!;
    for (let k = 0; k < 3; k++) {
      const v = nk - div255(cmyk[s + k]! * nk);
      out[d + k] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return out;
}

const toU8 = (b: Buffer): Uint8Array => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

/**
 * How damaged a file may be (here and in `probe`): a truncated file is refused, one with a libjpeg
 * warning ("Corrupt JPEG data: N extraneous bytes before marker"), is decoded, to the same pixels. sharp's default,
 * `'warning'`, refused those.
 */
export const DECODE_FAIL_ON = 'truncated' as const;

function open(input: Uint8Array): Sharp {
  return sharp(Buffer.from(input.buffer, input.byteOffset, input.byteLength), {
    failOn: DECODE_FAIL_ON,
    limitInputPixels: getLimits().maxPixels,
    sequentialRead: true,
  });
}

/** Samples in the file's own values (no profile applied): 8 bits, `channels` channels. */
async function rawSamples(
  input: Uint8Array,
  p: Probe,
  channels: 1 | 2 | 3 | 4,
): Promise<{ data: Uint8Array; width: number; height: number }> {
  // a gray source may come out as three equal channels: keep one
  const pipe =
    channels === 1 ? open(input).keepIccProfile().extractChannel(0) : open(input).keepIccProfile();
  // libvips reduces a 16-bit source to its high byte (`>> 8`) when it writes 8-bit samples
  const { data, info } = await pipe.raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== channels) throw new StepError(`unexpected channel count ${info.channels}`);
  return { data: toU8(data), width: info.width, height: info.height };
}

function asRaster(w: number, h: number, c: 3 | 4, data: Uint8Array, space: SpaceName): Raster {
  return makeRaster(w, h, c, contractSpace(space), data);
}

/** Replicate gray (and alpha) samples to RGB(A). */
function grayToRgb(data: Uint8Array, n: number, alpha: boolean): Uint8Array {
  const c = alpha ? 4 : 3;
  const out = new Uint8Array(n * c);
  const step = alpha ? 2 : 1;
  for (let i = 0; i < n; i++) {
    const g = data[i * step]!;
    out[i * c] = g;
    out[i * c + 1] = g;
    out[i * c + 2] = g;
    if (alpha) out[i * c + 3] = data[i * 2 + 1]!;
  }
  return out;
}

/**
 * Decode an upload or stored file for the pipeline. `space` is the job's working space. Throws `StepError` for a
 * source that cannot be read (32-bit float is refused: no single right mapping of its range to 8 bits).
 */
export async function decode(input: Uint8Array, space: SpaceName = SRGB): Promise<Decoded> {
  const p = await probe(input);
  const finish = (raster: Raster, change: InputChange | null): Decoded => {
    const upright = applyExifOrientation(raster, p.orientation);
    return {
      raster: upright,
      change,
      format: p.format,
      orientation: p.orientation,
      recordOrientation: p.orientation > 1 && p.format !== 'tiff',
      sourceMode: p.mode,
    };
  };
  const wide = (r: Raster, change: InputChange): Promise<Decoded> | Decoded => {
    if (space === SRGB) return finish(r, change);
    return srgbToSpace(r, space).then((out) => {
      change['icc_from'] ??= 'sRGB (untagged)';
      change['icc_to'] = SPACE_NAMES[space];
      return finish(out, change);
    });
  };

  if (p.mode === 'F') {
    throw new StepError(
      '32-bit floating-point images are not supported; convert to 8 or 16 bits first.',
    );
  }

  if (p.mode === 'RGB' || p.mode === 'RGBA') {
    const c = p.mode === 'RGB' ? 3 : 4;
    const change: InputChange = {};
    if (p.bitDepth === 16)
      Object.assign(change, { from_mode: p.mode, to_mode: p.mode, source_bits: 16, bits: 8 });
    const icc = p.icc;
    const keep = async (extra: InputChange) => {
      const s = await rawSamples(input, p, c);
      const raster = asRaster(s.width, s.height, c, s.data, SRGB);
      Object.assign(change, extra);
      if (space === SRGB) return finish(raster, Object.keys(change).length ? change : null);
      const out = await srgbToSpace(raster, space);
      change['from_mode'] = p.mode;
      change['to_mode'] = p.mode;
      change['icc_from'] ??= 'sRGB (untagged)';
      change['icc_to'] = SPACE_NAMES[space];
      return finish(out, change);
    };
    if (!icc) return keep({});
    const description = iccDescription(icc);
    if (description === null) {
      Object.assign(change, { from_mode: p.mode, to_mode: p.mode });
      return keep({ icc_ignored: 'unreadable profile' });
    }
    if (alreadyIn(space, icc, description)) {
      const s = await rawSamples(input, p, c);
      return finish(
        asRaster(s.width, s.height, c, s.data, space),
        Object.keys(change).length ? change : null,
      );
    }
    try {
      let pipe = open(input);
      if (space !== SRGB) {
        pipe = pipe
          .pipelineColorspace('scrgb')
          .withIccProfile(profilePath(profileBytes(space)!), { attach: false });
      }
      const raster = await rasterOf(pipe, c, { colorSpace: contractSpace(space) });
      Object.assign(change, {
        from_mode: p.mode,
        to_mode: p.mode,
        icc_from: description || 'unnamed profile',
        icc_to: SPACE_NAMES[space],
      });
      return finish(raster, change);
    } catch {
      Object.assign(change, { from_mode: p.mode, to_mode: p.mode });
      return keep({ icc_ignored: `cannot apply ${description || 'profile'}` });
    }
  }

  if (p.mode === 'CMYK') {
    const icc = p.icc;
    if (icc && iccDescription(icc) !== null) {
      try {
        let pipe = open(input);
        if (space !== SRGB)
          pipe = pipe.withIccProfile(profilePath(profileBytes(space)!), { attach: false });
        const raster = await rasterOf(pipe, 3, { colorSpace: contractSpace(space) });
        const change: InputChange = { from_mode: 'CMYK', to_mode: 'RGB', method: 'icc' };
        if (space !== SRGB) change['icc_to'] = SPACE_NAMES[space];
        return finish(raster, change);
      } catch {
        // an unreadable or mismatched embedded profile: the formula below
      }
    }
    const { data, info } = await open(input)
      .keepIccProfile()
      .pipelineColorspace('cmyk')
      .toColorspace('cmyk')
      .raw()
      .toBuffer({ resolveWithObject: true });
    const rgb = cmykToRgb(toU8(data), info.width, info.height);
    return wide(asRaster(info.width, info.height, 3, rgb, SRGB), {
      from_mode: 'CMYK',
      to_mode: 'RGB',
      method: 'formula',
    });
  }

  if (p.mode === 'I;16') {
    const s = await rawSamples(input, p, 1);
    const rgb = grayToRgb(s.data, s.width * s.height, false);
    return wide(asRaster(s.width, s.height, 3, rgb, SRGB), {
      from_mode: p.mode,
      to_mode: 'RGB',
      source_bits: 16,
      bits: 8,
      method: 'scaled',
    });
  }

  // L, LA, P, PA (and a 1-bit image, which libvips reads as L): gray and palette images become RGB, or RGBA with alpha
  const raster = await rasterOf(
    open(input).keepIccProfile().toColorspace('srgb'),
    p.hasAlpha ? 4 : 3,
    {
      colorSpace: 'srgb',
    },
  );
  return wide(raster, { from_mode: p.mode, to_mode: p.hasAlpha ? 'RGBA' : 'RGB' });
}

/** The raster as a sharp pipeline with limits applied: for callers that stream a resize from the file itself. */
export function openChecked(input: Uint8Array): Sharp {
  configureSharp();
  return open(input);
}

/**
 * Whether a failed fused decode may be retried by the two-step path. Only for what that path handles and this one
 * does not: an embedded profile libvips or lcms could not apply while converting into sRGB (the two-step path then
 * ignores the profile, `icc_ignored`). Anything else is final: a limit or safety refusal (`StepError`), an abort, a
 * truncated or corrupt file, an out-of-memory; retrying those would decode a refused file again, at full size.
 */
export function fusedFallbackAllowed(error: unknown, converting: boolean): boolean {
  if (!converting || error instanceof StepError || !(error instanceof Error)) return false;
  if (error.name === 'AbortError') return false;
  return /\bicc|profile|lcms|colou?r ?space/i.test(error.message);
}

export interface DecodedResized extends Decoded {
  /** `fit_down` left the source as it was (the resize step's history row says so). */
  kept: [number, number] | null;
  /** The resize was done while decoding (always true here; false from the fallback, which resizes after). */
  fused: boolean;
}

/**
 * Decode and resize in one libvips pass: the decoder shrinks while it reads (JPEG shrink-on-load, sequential access),
 * so a 48 MP photo is never held at full size: the peak is the decoder's strip buffers, not 4 bytes a pixel. Meant
 * for a job whose first pixel step is the resize (the common case). The result is the same size and color as
 * `decode` followed by `resize`; the pixels agree within the resize goldens' class (the shrink-on-load differs from
 * a full-size Lanczos by a level or so). A source this does not handle (CMYK, gray, palette, 16-bit, an unreadable or
 * unusable profile) falls back to `decode` then `resize`, so the answer is always right and only the memory differs.
 */
export async function decodeResized(
  input: Uint8Array,
  space: SpaceName,
  options: ResizeOptions,
): Promise<DecodedResized> {
  const p = await probe(input);
  const upright: [number, number] = p.orientation >= 5 ? [p.height, p.width] : [p.width, p.height];
  const plan = planResize(upright[0], upright[1], options); // refuses a result past the limits before any pixel
  const description = p.icc ? iccDescription(p.icc) : '';
  // A wide-gamut conversion goes through scRGB, and libvips would resize in it too (linear light), while the resize
  // is defined on the 8-bit encoded values: only an sRGB target, or a source already in the target space, is fused.
  const inSpace = !!p.icc && description !== null && alreadyIn(space, p.icc, description);
  const simple =
    (p.mode === 'RGB' || p.mode === 'RGBA') &&
    p.bitDepth === 8 &&
    plan.kind === 'resample' &&
    // libvips turns by the EXIF alone: a source whose orientation is in XMP or a raw profile takes the two-step path
    p.orientation === p.decoderOrientation &&
    description !== null &&
    (space === SRGB || inSpace);
  if (simple) {
    try {
      const c = p.mode === 'RGB' ? 3 : 4;
      const change: InputChange = {};
      let pipe = open(input);
      if (!p.icc || inSpace) {
        pipe = pipe.keepIccProfile();
      } else {
        // a tagged source into sRGB: libvips' default conversion, in 8 bits
        Object.assign(change, {
          from_mode: p.mode,
          to_mode: p.mode,
          icc_from: description || 'unnamed profile',
          icc_to: SPACE_NAMES[space],
        });
      }
      if (p.orientation > 1) pipe = pipe.autoOrient();
      const raster = await rasterOf(applyResize(pipe, plan), c, {
        colorSpace: contractSpace(space),
      });
      return {
        raster,
        change: Object.keys(change).length ? change : null,
        format: p.format,
        orientation: p.orientation,
        recordOrientation: p.orientation > 1 && p.format !== 'tiff',
        sourceMode: p.mode,
        kept: null,
        fused: true,
      };
    } catch (error) {
      if (!fusedFallbackAllowed(error, !!p.icc && !inSpace)) throw error;
      // the two-step path has the fallbacks for a profile that cannot be applied
    }
  }
  const decoded = await decode(input, space);
  const out = await resizeRaster(decoded.raster, options);
  return { ...decoded, raster: out.raster, kept: out.kept, fused: false };
}
