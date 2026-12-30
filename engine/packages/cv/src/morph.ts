// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Morphology: OpenCV's `erode` and `dilate` with a rectangle (separable running min or max, van Herk / Gil-Werman,
// three comparisons a sample whatever the size) and with the 3 x 3 ellipse, which OpenCV builds as a cross;
// `MORPH_OPEN`. OpenCV's default border for both is a constant that never wins (+inf for erode, -inf for dilate):
// samples outside the image are ignored. A dilation with `iterations` n and a rectangle is one rectangle of size
// n(k-1)+1, as OpenCV does it.

export type MorphPlane = Uint8Array | Float32Array;

/** Running min (or max) of `line[0..n)` over a centered window of `k` samples into `out`; outside samples are ignored. */
function runningExtreme(
  line: Float32Array,
  n: number,
  k: number,
  max: boolean,
  g: Float32Array,
  h: Float32Array,
  out: Float32Array,
): void {
  const r = k >> 1;
  const pad = max ? -Infinity : Infinity;
  const len = n + 2 * r;
  // padded[i] = line[i - r]; g = prefix extreme within each block of k, h = suffix extreme
  for (let i = 0; i < len; i++) {
    const v = i < r || i >= n + r ? pad : line[i - r]!;
    if (i % k === 0) g[i] = v;
    else {
      const p = g[i - 1]!;
      g[i] = max ? (v > p ? v : p) : v < p ? v : p;
    }
  }
  for (let i = len - 1; i >= 0; i--) {
    const v = i < r || i >= n + r ? pad : line[i - r]!;
    if (i === len - 1 || (i + 1) % k === 0) h[i] = v;
    else {
      const p = h[i + 1]!;
      h[i] = max ? (v > p ? v : p) : v < p ? v : p;
    }
  }
  for (let x = 0; x < n; x++) {
    const a = h[x]!;
    const b = g[x + k - 1]!;
    out[x] = max ? (a > b ? a : b) : a < b ? a : b;
  }
}

/** OpenCV's `erode` (or `dilate` with `max`) of one plane by a `kw` x `kh` rectangle (odd sizes), into a new plane. */
export function rectFilter<T extends MorphPlane>(
  src: T,
  width: number,
  height: number,
  kw: number,
  kh: number,
  max: boolean,
): T {
  const out = (
    src instanceof Uint8Array ? new Uint8Array(src.length) : new Float32Array(src.length)
  ) as T;
  const longest = Math.max(width, height);
  const line = new Float32Array(longest);
  const res = new Float32Array(longest);
  const g = new Float32Array(longest + Math.max(kw, kh));
  const h = new Float32Array(longest + Math.max(kw, kh));
  // rows into out, then columns of out in place
  for (let y = 0; y < height; y++) {
    const o = y * width;
    for (let x = 0; x < width; x++) line[x] = src[o + x]!;
    if (kw > 1) runningExtreme(line, width, kw, max, g, h, res);
    else res.set(line.subarray(0, width));
    for (let x = 0; x < width; x++) out[o + x] = res[x]!;
  }
  if (kh > 1) {
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) line[y] = out[y * width + x]!;
      runningExtreme(line, height, kh, max, g, h, res);
      for (let y = 0; y < height; y++) out[y * width + x] = res[y]!;
    }
  }
  return out;
}

/** OpenCV's `dilate(src, None, iterations=n)`: the 3 x 3 rectangle n times, which OpenCV runs as one (2n+1) square. */
export function dilateSquare(
  src: Uint8Array,
  width: number,
  height: number,
  iterations: number,
): Uint8Array {
  const k = 2 * iterations + 1;
  return rectFilter(src, width, height, k, k, true);
}

/**
 * OpenCV's `erode` / `dilate` of one 8-bit plane by `getStructuringElement(MORPH_ELLIPSE, (3, 3))`, which is the cross
 * (the corners are not in it).
 */
export function crossFilter(
  src: Uint8Array,
  width: number,
  height: number,
  max: boolean,
): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let y = 0; y < height; y++) {
    const o = y * width;
    for (let x = 0; x < width; x++) {
      let v = src[o + x]!;
      const take = (u: number) => {
        if (max ? u > v : u < v) v = u;
      };
      if (x > 0) take(src[o + x - 1]!);
      if (x + 1 < width) take(src[o + x + 1]!);
      if (y > 0) take(src[o - width + x]!);
      if (y + 1 < height) take(src[o + width + x]!);
      out[o + x] = v;
    }
  }
  return out;
}

/** OpenCV's `morphologyEx(plane, MORPH_OPEN, ellipse(3, 3))`: erode, then dilate. */
export function openCross(src: Uint8Array, width: number, height: number): Uint8Array {
  return crossFilter(crossFilter(src, width, height, false), width, height, true);
}
