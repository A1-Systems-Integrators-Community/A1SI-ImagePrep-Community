// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The synthetic photo of the perf gates (gradients, edges and noise: the statistics the steps depend on).

/** A 4:3 size near `megapixels`, both sides multiples of 24 (8160 x 6120 at 50 MP), as camera sizes are. */
export function sizeFor(megapixels) {
  const height = Math.round(Math.sqrt((megapixels * 1e6) / (4 / 3)) / 24) * 24;
  return [Math.round((megapixels * 1e6) / height / 24) * 24, height];
}

export function makePhoto(width, height) {
  const data = new Uint8Array(width * height * 3);
  let s = 0x9e3779b9;
  const next = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  for (let y = 0; y < height; y++) {
    const fy = y / height;
    for (let x = 0; x < width; x++) {
      const fx = x / width;
      const block = ((x >> 7) + (y >> 7)) & 1 ? 18 : 0;
      const base = 90 + 80 * Math.sin(fx * 9) * Math.cos(fy * 7) + 40 * fx + block;
      const o = (y * width + x) * 3;
      for (let c = 0; c < 3; c++)
        data[o + c] = Math.max(0, Math.min(255, base + (c - 1) * 12 * fy + (next() - 0.5) * 14));
    }
  }
  return { width, height, channels: 3, data };
}
