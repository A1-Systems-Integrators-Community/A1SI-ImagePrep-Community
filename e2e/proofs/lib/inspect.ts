// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What a file really is, read from its bytes by a decoder that is not the app's own pipeline code (sharp's metadata and
 * a small container walker): format, size, colour mode, ICC profile, EXIF fields, XMP, IPTC and text.
 * The proofs trust this, not the API's account of the file.
 */
import sharp from 'sharp';
import { ascii, isJpeg, isPng, isWebp, jpegSegments, pngChunks, riffChunks } from './containers';
import { proofModule } from './module';

export interface ExifSummary {
  present: boolean;
  make?: string;
  model?: string;
  orientation?: number;
  gps: boolean;
}

/** A tag of an EXIF block, and where it stands. */
export interface ExifEntry {
  ifd: 'image' | 'exif' | 'gps';
  tag: number;
  text(): string;
  short(): number;
}

export interface Inspected {
  bytes: number;
  format: string;
  width: number;
  height: number;
  channels: number;
  hasAlpha: boolean;
  space: string;
  depth: string;
  density?: number;
  orientation?: number;
  progressive?: boolean;
  subsampling?: string;
  iccDescription?: string;
  hasIcc: boolean;
  exif: ExifSummary;
  xmp: boolean;
  iptc: boolean;
  /** A PNG's text chunks by keyword, and a JPEG's comments and other application segments by name. */
  textKeys: string[];
}

/** The tags of an EXIF block, the TIFF structure with or without "Exif\0\0"; null when it is none. */
function exifEntries(block: Buffer | undefined): ExifEntry[] | null {
  if (!block || block.length < 12) return null;
  const start = ascii(block, 0, 6) === 'Exif\0\0' ? 6 : 0;
  const tiff = block.subarray(start);
  const little = ascii(tiff, 0, 2) === 'II';
  if (!little && ascii(tiff, 0, 2) !== 'MM') return null;
  const u16 = (o: number): number => (little ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number): number => (little ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const text = (entry: number): string => {
    const count = u32(entry + 4);
    const at = count <= 4 ? entry + 8 : u32(entry + 8);
    return ascii(tiff, at, at + count).replace(/\0.*$/s, '').trim();
  };
  const found: ExifEntry[] = [];
  const walk = (ifd: ExifEntry['ifd'], at: number): void => {
    if (at <= 0 || at + 2 > tiff.length) return;
    const n = u16(at);
    for (let i = 0; i < n && at + 2 + i * 12 + 12 <= tiff.length; i++) {
      const entry = at + 2 + i * 12;
      const tag = u16(entry);
      found.push({ ifd, tag, text: () => text(entry), short: () => u16(entry + 8) });
      if (ifd === 'image' && tag === 0x8769) walk('exif', u32(entry + 8));
      if (ifd === 'image' && tag === 0x8825) walk('gps', u32(entry + 8));
    }
  };
  try {
    walk('image', u32(4));
  } catch {
    // a damaged block: what was read stays
  }
  return found;
}

/** What the proofs assert on. */
function exifSummary(entries: ExifEntry[] | null): ExifSummary {
  const of = (tag: number): ExifEntry | undefined => entries?.find((e) => e.ifd === 'image' && e.tag === tag);
  return {
    present: entries !== null,
    make: of(0x010f)?.text(),
    model: of(0x0110)?.text(),
    orientation: of(0x0112)?.short(),
    gps: Boolean(entries?.some((e) => e.ifd === 'gps' && (e.tag === 0x0002 || e.tag === 0x0004))),
  };
}

/** The description of an ICC profile ("sRGB IEC61966-2.1", "Display P3"), or undefined. */
export function iccDescription(icc: Buffer | undefined): string | undefined {
  if (!icc || icc.length < 132) return undefined;
  const count = icc.readUInt32BE(128);
  for (let i = 0; i < count && 132 + i * 12 + 12 <= icc.length; i++) {
    const at = 132 + i * 12;
    if (ascii(icc, at, at + 4) !== 'desc') continue;
    const offset = icc.readUInt32BE(at + 4);
    const type = ascii(icc, offset, offset + 4);
    if (type === 'desc') {
      const length = icc.readUInt32BE(offset + 8);
      return ascii(icc, offset + 12, offset + 12 + Math.max(0, length - 1));
    }
    if (type === 'mluc') {
      // The first record: language, country, length, offset (from the tag's start); the text is UTF-16 big-endian.
      const length = icc.readUInt32BE(offset + 20);
      const text = Buffer.from(icc.subarray(offset + icc.readUInt32BE(offset + 24), offset + icc.readUInt32BE(offset + 24) + length));
      return text.swap16().toString('utf16le').replace(/\0/g, '').trim();
    }
  }
  return undefined;
}

export async function inspect(bytes: Buffer): Promise<Inspected> {
  const meta = await sharp(bytes, { failOn: 'none', limitInputPixels: false }).metadata();
  let xmp = false;
  let iptc = false;
  let exifBlock: Buffer | undefined = meta.exif;
  let icc: Buffer | undefined = meta.icc;
  const textKeys: string[] = [];
  if (isPng(bytes)) {
    for (const chunk of pngChunks(bytes)) {
      if (chunk.type === 'eXIf') exifBlock = chunk.data;
      else if (chunk.type === 'tEXt' || chunk.type === 'iTXt' || chunk.type === 'zTXt') {
        const key = ascii(chunk.data, 0, Math.max(0, chunk.data.indexOf(0)));
        textKeys.push(key);
        if (key === 'XML:com.adobe.xmp') xmp = true;
      }
    }
  } else if (isJpeg(bytes)) {
    for (const s of jpegSegments(bytes)) {
      const head = ascii(s.data, 0, 30);
      if (s.marker === 0xe1 && head.startsWith('http://ns.adobe.com/xap/1.0/')) xmp = true;
      else if (s.marker === 0xe1 && head.startsWith('Exif')) exifBlock = s.data;
      else if (s.marker === 0xed) iptc = true;
      // A comment, and every application segment that has no place of its own (APP2 is the profile, APP13 the IPTC above,
      // APP14 Adobe's colour transform)
      else if (s.marker === 0xfe) textKeys.push('COM');
      else if (s.marker >= 0xe3 && s.marker <= 0xef && s.marker !== 0xee) textKeys.push(`APP${s.marker - 0xe0}`);
    }
  } else if (isWebp(bytes)) {
    for (const chunk of riffChunks(bytes)) {
      if (chunk.type === 'XMP ') xmp = true;
      else if (chunk.type === 'EXIF') exifBlock = chunk.data;
      else if (chunk.type === 'ICCP') icc = chunk.data;
    }
  } else {
    // AVIF, TIFF and the rest: libvips' view.
    xmp = Boolean(meta.xmp);
    iptc = Boolean(meta.iptc);
  }
  const entries = exifEntries(exifBlock);
  return {
    bytes: bytes.length,
    format: meta.format ?? 'unknown',
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    channels: meta.channels ?? 0,
    hasAlpha: Boolean(meta.hasAlpha),
    space: meta.space ?? 'unknown',
    depth: meta.depth ?? 'unknown',
    density: meta.density,
    orientation: meta.orientation,
    progressive: meta.isProgressive,
    subsampling: meta.chromaSubsampling,
    iccDescription: iccDescription(icc),
    hasIcc: Boolean(icc),
    exif: exifSummary(entries),
    xmp,
    iptc,
    textKeys,
    ...(await proofModule.inspect?.(bytes, entries ?? [])),
  } as Inspected;
}
