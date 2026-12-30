// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// WebP: the EXIF and XMP chunks, as libwebp's demuxer finds them.

const FLAG_EXIF = 0x08;
const FLAG_XMP = 0x04;

interface Chunk {
  fourcc: string;
  data: Uint8Array;
}

const ascii = (data: Uint8Array, at: number) =>
  String.fromCharCode(data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!);

/** Whether `data` is a RIFF WebP container. */
export function isWebp(data: Uint8Array): boolean {
  return data.length >= 12 && ascii(data, 0) === 'RIFF' && ascii(data, 8) === 'WEBP';
}

/** The chunks inside the RIFF size (and the file), each once; a chunk that runs past the end ends the list. */
function chunks(data: Uint8Array): Chunk[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const end = Math.min(data.length, 8 + view.getUint32(4, true));
  const out: Chunk[] = [];
  let at = 12;
  while (at + 8 <= end) {
    const length = view.getUint32(at + 4, true);
    const stop = at + 8 + length;
    if (stop > end) break;
    out.push({ fourcc: ascii(data, at), data: data.subarray(at + 8, stop) });
    at = stop + (length & 1);
  }
  return out;
}

export interface WebpMetadata {
  exif: Uint8Array | null;
  xmp: Uint8Array | null;
}

/**
 * The first EXIF and XMP chunks, as libwebp's demuxer stores them: only in the extended format (a VP8X chunk first)
 * and only when VP8X's flag for that chunk is set.
 */
export function webpMetadata(data: Uint8Array): WebpMetadata {
  const found: WebpMetadata = { exif: null, xmp: null };
  if (!isWebp(data)) return found;
  const list = chunks(data);
  if (list[0]?.fourcc !== 'VP8X' || list[0].data.length < 10) return found;
  const flags = list[0].data[0]!;
  for (const c of list) {
    if (c.fourcc === 'EXIF' && flags & FLAG_EXIF && !found.exif) found.exif = c.data;
    if (c.fourcc === 'XMP ' && flags & FLAG_XMP && !found.xmp) found.xmp = c.data;
  }
  return found;
}
