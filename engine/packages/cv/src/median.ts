// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// OpenCV's `medianBlur` of one 8-bit plane: a k x k median with a replicated border (its choice for this function).
// A median is exact whatever the algorithm, so this is Huang's sliding histogram with the median tracked as the window
// moves: per sample, k additions and k removals plus a short walk, for every odd k.

export function medianBlur(
  src: Uint8Array,
  width: number,
  height: number,
  ksize: number,
): Uint8Array {
  const out = new Uint8Array(src.length);
  const r = ksize >> 1;
  const half = (ksize * ksize) >> 1; // the median is the value with `half` samples below it
  const hist = new Int32Array(256);
  const colIndex = new Int32Array(width + 2 * r);
  for (let i = 0; i < colIndex.length; i++) colIndex[i] = Math.min(width - 1, Math.max(0, i - r));
  const rowOf = (y: number) => Math.min(height - 1, Math.max(0, y)) * width;
  const rows = new Int32Array(ksize);
  for (let y = 0; y < height; y++) {
    for (let i = 0; i < ksize; i++) rows[i] = rowOf(y - r + i);
    hist.fill(0);
    // the window of x = 0 covers padded columns 0 .. 2r
    for (let i = 0; i < ksize; i++) {
      const ro = rows[i]!;
      for (let c = 0; c < ksize; c++) hist[src[ro + colIndex[c]!]!]!++;
    }
    let med = 0;
    let below = 0; // samples < med
    while (below + hist[med]! <= half) below += hist[med++]!;
    out[y * width] = med;
    for (let x = 1; x < width; x++) {
      const leave = colIndex[x - 1]!;
      const enter = colIndex[x + 2 * r]!;
      for (let i = 0; i < ksize; i++) {
        const ro = rows[i]!;
        const a = src[ro + leave]!;
        const b = src[ro + enter]!;
        hist[a]!--;
        if (a < med) below--;
        hist[b]!++;
        if (b < med) below++;
      }
      // move the median until `below <= half < below + hist[med]`
      while (below > half) below -= hist[--med]!;
      while (below + hist[med]! <= half) below += hist[med++]!;
      out[y * width + x] = med;
    }
  }
  return out;
}
