// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The working colour space of a job (`color_space`): sRGB (the default, no profile in the output),
// Display P3 or Adobe RGB (1998). The two wide-gamut ICC v2 matrix profiles are built here from the published
// primaries, byte for byte equal to the reference files (a test compares them with the committed ones), so no
// asset file ships. Conversions go through libvips with `scrgb` as the pipeline space, which does not clip wide
// gamut between profiles.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Options, Raster, SpaceName } from './types.js';
import { chans, rasterOf, sharpOf } from './raster.js';
import { roundHalfEven, stripControls } from './util.js';

export const SRGB: SpaceName = 'srgb';
export const DISPLAY_P3: SpaceName = 'display_p3';
export const ADOBE_RGB: SpaceName = 'adobe_rgb';
export const COLOUR_SPACES: readonly SpaceName[] = [SRGB, DISPLAY_P3, ADOBE_RGB];

/** The name recorded in history (`icc_to`) and shown to people. */
export const SPACE_NAMES: Readonly<Record<SpaceName, string>> = {
  srgb: 'sRGB',
  display_p3: 'Display P3',
  adobe_rgb: 'Adobe RGB (1998)',
};

/** The contract's `ColourSpace` name for a job space. */
export function contractSpace(space: SpaceName): Raster['colourSpace'] {
  return space === 'display_p3' ? 'display-p3' : space === 'adobe_rgb' ? 'adobe-rgb' : 'srgb';
}

export function jobColourSpace(config: Options): SpaceName {
  const value = String(config['color_profile'] ?? '')
    .trim()
    .toLowerCase();
  return (COLOUR_SPACES as readonly string[]).includes(value) ? (value as SpaceName) : SRGB;
}

type Vec = [number, number, number];
type Mat = [Vec, Vec, Vec];

// Published primaries (CIE xy) and the D65 white. Display P3: DCI-P3 primaries, D65, the sRGB curve. Adobe RGB
// (1998): Adobe's encoding specification, D65, gamma 563/256.
const D65: [number, number] = [0.3127, 0.329];
const PRIMARIES: Record<SpaceName, [[number, number], [number, number], [number, number]]> = {
  srgb: [
    [0.64, 0.33],
    [0.3, 0.6],
    [0.15, 0.06],
  ],
  display_p3: [
    [0.68, 0.32],
    [0.265, 0.69],
    [0.15, 0.06],
  ],
  adobe_rgb: [
    [0.64, 0.33],
    [0.21, 0.71],
    [0.15, 0.06],
  ],
};
const DESCRIPTIONS: Record<string, string> = {
  display_p3: 'Display P3 (A1SI)',
  adobe_rgb: 'Adobe RGB (1998) compatible (A1SI)',
};
const COPYRIGHT = 'CC0 1.0: no rights reserved, A1 Systems Integrators LLC';
const D50: Vec = [0.9642, 1.0, 0.8249];
const BRADFORD: Mat = [
  [0.8951, 0.2664, -0.1614],
  [-0.7502, 1.7135, 0.0367],
  [0.0389, -0.0685, 1.0296],
];

const xyz = (xy: [number, number]): Vec => [xy[0] / xy[1], 1, (1 - xy[0] - xy[1]) / xy[1]];
const mul = (a: Mat, b: Mat): Mat =>
  a.map((row, i) =>
    row.map((_, j) => row.reduce((s, _v, k) => s + a[i]![k]! * b[k]![j]!, 0)),
  ) as Mat;
const apply = (m: Mat, v: Vec): Vec =>
  m.map((row) => row.reduce((s, x, k) => s + x * v[k]!, 0)) as Vec;
function inverse(m: Mat): Mat {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [
    [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
}

/** The D50-adapted XYZ of the red, green and blue primaries (Bradford), as an ICC matrix profile stores them. */
export function colorants(space: SpaceName): [Vec, Vec, Vec] {
  const columns = PRIMARIES[space].map(xyz);
  const primaries = [0, 1, 2].map((i) => [0, 1, 2].map((j) => columns[j]![i]!)) as Mat;
  const scale = apply(inverse(primaries), xyz(D65));
  const toXyz = primaries.map((row, i) => row.map((_, j) => primaries[i]![j]! * scale[j]!)) as Mat;
  const srcCone = apply(BRADFORD, xyz(D65));
  const dstCone = apply(BRADFORD, D50);
  const gain = [0, 1, 2].map((i) =>
    [0, 1, 2].map((j) => (i === j ? dstCone[i]! / srcCone[i]! : 0)),
  ) as Mat;
  const adapted = mul(mul(mul(inverse(BRADFORD), gain), BRADFORD), toXyz);
  return [0, 1, 2].map((j) => [0, 1, 2].map((i) => adapted[i]![j]!)) as [Vec, Vec, Vec];
}

function s15f16(value: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(roundHalfEven(value * 65536));
  return b;
}

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

function toneCurve(space: SpaceName): Buffer {
  if (space === 'adobe_rgb') {
    return Buffer.concat([
      Buffer.from('curv\0\0\0\0', 'latin1'),
      u32(1),
      Buffer.from([563 >> 8, 563 & 255, 0, 0]),
    ]);
  }
  const table = Buffer.alloc(1024 * 2);
  for (let i = 0; i < 1024; i++) {
    const v = i / 1023;
    const linear = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    table.writeUInt16BE(roundHalfEven(linear * 65535), i * 2);
  }
  return Buffer.concat([Buffer.from('curv\0\0\0\0', 'latin1'), u32(1024), table]);
}

/** An ICC v2.1 RGB display profile (matrix and tone curves) for a wide-gamut `space`; deterministic. */
export function buildProfile(space: SpaceName): Buffer {
  const description = Buffer.from(DESCRIPTIONS[space]!, 'ascii');
  const desc = Buffer.concat([
    Buffer.from('desc\0\0\0\0', 'latin1'),
    u32(description.length + 1),
    description,
    Buffer.from([0]),
    u32(0),
    u32(0),
    Buffer.alloc(3), // ScriptCode: HB
    Buffer.alloc(67),
  ]);
  const cprt = Buffer.concat([
    Buffer.from('text\0\0\0\0', 'latin1'),
    Buffer.from(COPYRIGHT, 'ascii'),
    Buffer.from([0]),
  ]);
  const xyzTag = (v: Vec) =>
    Buffer.concat([Buffer.from('XYZ \0\0\0\0', 'latin1'), ...v.map(s15f16)]);
  const [red, green, blue] = colorants(space);
  const trc = toneCurve(space);
  const tags: Array<[string, Buffer]> = [
    ['desc', desc],
    ['cprt', cprt],
    ['wtpt', xyzTag(xyz(D65))],
    ['rXYZ', xyzTag(red)],
    ['gXYZ', xyzTag(green)],
    ['bXYZ', xyzTag(blue)],
    ['rTRC', trc],
    ['gTRC', trc],
    ['bTRC', trc],
  ];
  const offset = 128 + 4 + 12 * tags.length;
  const table: Buffer[] = [];
  const data: Buffer[] = [];
  const placed = new Map<string, number>();
  let used = 0;
  for (const [signature, raw] of tags) {
    const body = Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4)]);
    const key = body.toString('latin1');
    if (!placed.has(key)) {
      placed.set(key, offset + used);
      data.push(body);
      used += body.length;
    }
    table.push(Buffer.from(signature, 'latin1'), u32(placed.get(key)!), u32(body.length));
  }
  const size = offset + used;
  const date = Buffer.alloc(12);
  [2026, 11, 2, 0, 0, 0].forEach((v, i) => date.writeUInt16BE(v, i * 2));
  const header = Buffer.concat([
    u32(size),
    Buffer.from('lcms', 'latin1'),
    u32(0x02100000),
    Buffer.from('mntrRGB XYZ ', 'latin1'),
    date,
    Buffer.from('acsp', 'latin1'),
    Buffer.from('APPL', 'latin1'),
    Buffer.alloc(20),
    u32(0),
    ...D50.map(s15f16),
    Buffer.from('A1SI', 'latin1'),
    Buffer.alloc(44),
  ]);
  if (header.length !== 128) throw new Error('ICC header must be 128 bytes');
  return Buffer.concat([header, u32(tags.length), ...table, ...data]);
}

const profiles = new Map<string, Buffer>();

/** The bundled ICC profile of a wide-gamut space; null for sRGB (outputs in sRGB carry no profile). */
export function profileBytes(space: SpaceName): Uint8Array | null {
  if (space === SRGB) return null;
  let p = profiles.get(space);
  if (!p) {
    p = buildProfile(space);
    profiles.set(space, p);
  }
  return p;
}

const paths = new Map<string, string>();
let profileDir: string | null = null;

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/**
 * libvips takes a profile as a file. It goes into this process's own folder (`mkdtemp`, owner-only, under the
 * process's temp root, removed at exit), written under a temporary name with `wx` and renamed, so a pre-created file
 * or a crash cannot leave a name that holds other bytes; a reused path is verified against the profile's SHA-256.
 */
export function profilePath(icc: Uint8Array): string {
  const hash = sha(icc);
  const known = paths.get(hash);
  if (known) {
    try {
      if (sha(readFileSync(known)) === hash) return known;
    } catch {
      // gone or unreadable: written again below
    }
  }
  if (!profileDir) {
    profileDir = mkdtempSync(path.join(tmpdir(), 'imageprep-icc-'));
    const dir = profileDir;
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  }
  const target = path.join(profileDir, `${hash.slice(0, 24)}.icc`);
  // a random temporary name: one left by a failed write or rename never blocks the next `wx`
  const temp = path.join(profileDir, `.${hash.slice(0, 12)}.${randomBytes(8).toString('hex')}.tmp`);
  writeFileSync(temp, icc, { flag: 'wx', mode: 0o600 });
  renameSync(temp, target);
  paths.set(hash, target);
  return target;
}

const MAX_ICC_BYTES = 8 * 1024 * 1024;
const MAX_ICC_TAGS = 100;
const DESCRIPTION_CHARS = 256;

/**
 * Whether the bytes are a structurally sound ICC profile for RGB, grey or CMYK: the header's size field is at most
 * the length (which is at most 8 MiB), the signature is there, the version, colour space and connection space are
 * known, there are at most 100 tags and every tag lies after the tag table and inside the header's size. An invalid
 * profile is never handed to lcms: callers treat it as absent (`icc_ignored`).
 */
export function validIcc(icc: Uint8Array): boolean {
  if (icc.byteLength < 132 || icc.byteLength > MAX_ICC_BYTES) return false;
  const b = Buffer.from(icc.buffer, icc.byteOffset, icc.byteLength);
  // The header's size bounds the profile (lcms reads no further): bytes after it, as some writers pad, are ignored
  const end = b.readUInt32BE(0);
  if (end < 132 || end > b.length) return false;
  if (b.toString('latin1', 36, 40) !== 'acsp') return false;
  if (b[8]! < 2 || b[8]! > 5) return false;
  if (!['RGB ', 'GRAY', 'CMYK'].includes(b.toString('latin1', 16, 20))) return false;
  if (!['XYZ ', 'Lab '].includes(b.toString('latin1', 20, 24))) return false;
  const count = b.readUInt32BE(128);
  if (count < 1 || count > MAX_ICC_TAGS) return false;
  const tableEnd = 132 + count * 12;
  if (tableEnd > end) return false;
  for (let i = 0; i < count; i++) {
    const off = b.readUInt32BE(132 + i * 12 + 4);
    const size = b.readUInt32BE(132 + i * 12 + 8);
    if (off < tableEnd || size < 8 || off + size > end) return false;
  }
  return true;
}

/** A description for history and people: control characters out, at most 256 characters. */
function cleanDescription(text: string): string {
  return stripControls(text).trim().slice(0, DESCRIPTION_CHARS);
}

/** The profile description (`desc` tag, v2 or v4) or null when the bytes are not a sound ICC profile. */
export function iccDescription(icc: Uint8Array): string | null {
  if (!validIcc(icc)) return null;
  try {
    const b = Buffer.from(icc.buffer, icc.byteOffset, icc.byteLength);
    const count = b.readUInt32BE(128);
    for (let i = 0; i < count; i++) {
      const at = 132 + i * 12;
      if (b.toString('latin1', at, at + 4) !== 'desc') continue;
      const off = b.readUInt32BE(at + 4);
      const len = b.readUInt32BE(at + 8);
      const end = off + len;
      const type = b.toString('latin1', off, off + 4);
      if (type === 'desc') {
        const n = b.readUInt32BE(off + 8);
        if (off + 12 + n > end) return null;
        return cleanDescription(b.toString('latin1', off + 12, off + 12 + Math.max(0, n - 1)));
      }
      if (type === 'mluc') {
        const records = b.readUInt32BE(off + 8);
        if (records < 1) return '';
        const rlen = b.readUInt32BE(off + 20);
        const roff = b.readUInt32BE(off + 24);
        if (off + roff + rlen > end) return null;
        return cleanDescription(
          Buffer.from(b.subarray(off + roff, off + roff + rlen))
            .swap16()
            .toString('utf16le'),
        );
      }
      return null;
    }
    return '';
  } catch {
    return null;
  }
}

/** Descriptions of profiles in the same space as the working space (a source tagged with one is left alone). */
const SAME_SPACE: Record<SpaceName, string> = {
  srgb: 'srgb',
  display_p3: 'display p3',
  adobe_rgb: 'adobe rgb (1998)',
};

/** Whether a source tagged with `icc` (described as `description`) is already in the working `space`. */
export function alreadyIn(space: SpaceName, icc: Uint8Array, description: string): boolean {
  const own = profileBytes(space);
  if (own && Buffer.compare(Buffer.from(icc), Buffer.from(own)) === 0) return true;
  return description.toLowerCase().startsWith(SAME_SPACE[space]);
}

// ---- Colours the user gives are sRGB ---------------------------------------------------------------------------

const decodeCurve = (v: number, space: SpaceName): number =>
  space === 'adobe_rgb'
    ? v ** (563 / 256)
    : v <= 0.04045
      ? v / 12.92
      : ((v + 0.055) / 1.055) ** 2.4;
const encodeCurve = (v: number, space: SpaceName): number => {
  const x = Math.min(1, Math.max(0, v));
  return space === 'adobe_rgb'
    ? x ** (256 / 563)
    : x <= 0.0031308
      ? x * 12.92
      : 1.055 * x ** (1 / 2.4) - 0.055;
};

/** Rows are the XYZ of R, G, B (columns of the matrix). */
function rgbToXyz(space: SpaceName): Mat {
  const [r, g, b] = colorants(space);
  return [0, 1, 2].map((i) => [r[i]!, g[i]!, b[i]!]) as Mat;
}

/**
 * A colour the user gave as sRGB (`#rrggbb`, a fill colour) as values in `space`, so a border, pad or watermark looks
 * the same whatever the working space. An alpha value is kept. null stays null.
 */
export function fromSrgb(
  colour: readonly number[] | null | undefined,
  space: SpaceName,
): number[] | null {
  if (!colour) return null;
  if (space === SRGB) return [...colour];
  const lin = colour.slice(0, 3).map((v) => decodeCurve(v / 255, 'srgb')) as Vec;
  const xyzD50 = apply(rgbToXyz('srgb'), lin);
  const out = apply(inverse(rgbToXyz(space)), xyzD50).map((v) =>
    roundHalfEven(encodeCurve(v, space) * 255),
  );
  return [...out, ...colour.slice(3)];
}

/** Convert an sRGB raster into the wide-gamut `space` (no clipping: sRGB is inside), through libvips and scRGB. */
export async function srgbToSpace(r: Raster, space: SpaceName): Promise<Raster> {
  const icc = space === SRGB ? null : profileBytes(space);
  if (!icc) return r;
  const piped = sharpOf(r)
    .pipelineColourspace('scrgb')
    .withIccProfile(profilePath(icc), { attach: false });
  const out = await rasterOf(piped, chans(r), { colourSpace: contractSpace(space) });
  return out;
}
