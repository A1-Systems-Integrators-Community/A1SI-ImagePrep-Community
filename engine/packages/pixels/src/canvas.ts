// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Canvas operations: border, aspect-ratio pad, circle crop. All exact (class X): sizes are truncated from
// double-precision arithmetic, and the mask blend rounds half up in integers (`div255`).
import { StepError, type Raster } from './types.js';
import { bytes, div255 } from './raster.js';
import { checkOutputSize } from './limits.js';
import { parsePadRatio, roundHalfEven } from './util.js';

type Colour = readonly number[];

/** The raster inside a larger canvas filled with `fill` (alpha 255 when it has none). */
export function expand(
  r: Raster,
  left: number,
  top: number,
  right: number,
  bottom: number,
  fill: Colour,
): Raster {
  const c = r.channels;
  const w = r.width + left + right;
  const h = r.height + top + bottom;
  const out = new Uint8Array(w * h * c);
  const pixel = [fill[0] ?? 0, fill[1] ?? 0, fill[2] ?? 0, fill[3] ?? 255].slice(0, c);
  if (pixel.some((v) => v !== 0)) {
    for (let i = 0; i < w * h; i++) for (let k = 0; k < c; k++) out[i * c + k] = pixel[k]!;
  }
  const src = bytes(r);
  for (let y = 0; y < r.height; y++) {
    out.set(src.subarray(y * r.width * c, (y + 1) * r.width * c), ((top + y) * w + left) * c);
  }
  return { ...r, width: w, height: h, data: out };
}

/** `add_border`: a uniform border; refused past the upload limits before it is allocated. */
export function addBorder(r: Raster, width: number, colour: Colour = [0, 0, 0]): Raster {
  if (width <= 0) return r;
  checkOutputSize(
    r.width + 2 * width,
    r.height + 2 * width,
    `A ${width} px border on a ${r.width}x${r.height} image`,
  );
  return expand(r, width, width, width, width, colour);
}

/** `aspect_ratio_pad`: bars to reach "W:H" without cropping; the input when it is already there. */
export function aspectRatioPad(r: Raster, targetRatio: string, fill: Colour = [0, 0, 0]): Raster {
  const target = parsePadRatio(targetRatio);
  if (target === null) return r;
  const srcRatio = r.width / r.height;
  if (Math.abs(srcRatio - target) < 0.01) return r;
  const what = `Padding a ${r.width}x${r.height} image to ${targetRatio}`;
  if (srcRatio > target) {
    // a ratio that underflowed to 0.0 is refused as a division by zero
    if (target === 0) throw new StepError('float division by zero');
    const quotient = r.width / target;
    // a subnormal ratio: the float quotient overflows to inf, which is no size
    if (!Number.isFinite(quotient)) throw new StepError('cannot convert float infinity to integer');
    const newH = Math.trunc(quotient);
    checkOutputSize(r.width, newH, what);
    const top = Math.floor((newH - r.height) / 2);
    return expand(r, 0, top, 0, newH - r.height - top, fill);
  }
  const product = r.height * target;
  // an infinite product is no size
  if (!Number.isFinite(product)) throw new StepError('cannot convert float infinity to integer');
  const newW = Math.trunc(product);
  checkOutputSize(newW, r.height, what);
  const left = Math.floor((newW - r.width) / 2);
  return expand(r, left, 0, newW - r.width - left, 0, fill);
}

/** The circle inscribed in a `side` square: each pixel's coverage from its centre's distance (float32 arithmetic). */
export function circleMask(side: number): Uint8Array {
  const f = Math.fround;
  const radius = side / 2;
  const offsets = new Float32Array(side);
  for (let i = 0; i < side; i++) offsets[i] = f(f(i) + f(0.5 - radius));
  const sq = new Float32Array(side);
  for (let i = 0; i < side; i++) sq[i] = f(offsets[i]! * offsets[i]!);
  const edge = f(radius + 0.5);
  const mask = new Uint8Array(side * side);
  for (let y = 0; y < side; y++) {
    const rowSq = sq[y]!;
    for (let x = 0; x < side; x++) {
      const d = f(Math.sqrt(f(sq[x]! + rowSq)));
      let cov = f(edge - d);
      cov = cov < 0 ? 0 : cov > 1 ? 1 : cov;
      mask[y * side + x] = roundHalfEven(f(cov * 255));
    }
  }
  return mask;
}

/**
 * `circle_crop`: the centred square of side min(w, h), transparent outside its inscribed circle with a one-pixel
 * anti-aliased edge; an alpha the image has is kept inside. With `background` (JPEG output) the outside is that
 * colour and the result RGB. The colour under full transparency is cleared.
 */
export function circleCrop(r: Raster, background: Colour | null = null): Raster {
  const side = Math.min(r.width, r.height);
  const left = Math.floor((r.width - side) / 2);
  const top = Math.floor((r.height - side) / 2);
  const src = bytes(r);
  const c = r.channels;
  const mask = circleMask(side);
  const out = new Uint8Array(side * side * (background ? 3 : 4));
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const m = mask[y * side + x]!;
      const s = ((top + y) * r.width + left + x) * c;
      const a = c === 4 ? Math.trunc((src[s + 3]! * m) / 255) : m; // ImageChops.multiply truncates
      if (background) {
        const d = (y * side + x) * 3;
        for (let k = 0; k < 3; k++) {
          // paste(square, mask=a): BLEND(mask, background, source)
          out[d + k] = div255(background[k]! * (255 - a) + src[s + k]! * a);
        }
      } else {
        const d = (y * side + x) * 4;
        if (a === 0) continue; // already (0, 0, 0, 0)
        out[d] = src[s]!;
        out[d + 1] = src[s + 1]!;
        out[d + 2] = src[s + 2]!;
        out[d + 3] = a;
      }
    }
  }
  return { ...r, width: side, height: side, channels: background ? 3 : 4, data: out };
}
