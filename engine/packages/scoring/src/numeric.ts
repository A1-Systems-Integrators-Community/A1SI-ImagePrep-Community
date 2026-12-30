// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The array statistics the scoring uses, and only those: percentile (linear), median, mean, std (population), a degree-1
// least-squares fit and its values, clip, sort and rank, and the two border reflections.

export type NumArray = ArrayLike<number>;

export function mean(values: NumArray): number {
  let s = 0;
  for (let i = 0; i < values.length; i++) s += values[i] as number;
  return s / values.length;
}

/** `np.std`: the population standard deviation. */
export function std(values: NumArray): number {
  const m = mean(values);
  let s = 0;
  for (let i = 0; i < values.length; i++) {
    const d = (values[i] as number) - m;
    s += d * d;
  }
  return Math.sqrt(s / values.length);
}

/** `np.percentile(values, q)` with the default linear interpolation. `values` is sorted in place if it is a typed array. */
export function percentile(
  values: Float64Array | Float32Array | Int16Array | Int32Array | number[],
  q: number,
): number {
  const sorted = Float64Array.from(values).sort();
  return percentileSorted(sorted, q);
}

export function percentileSorted(sorted: NumArray, q: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  const pos = ((n - 1) * q) / 100;
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, n - 1);
  const frac = pos - lo;
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * frac;
}

/** `np.median`. */
export function median(values: NumArray): number {
  return percentile(Float64Array.from(values as ArrayLike<number>), 50);
}

/** `np.polyfit(x, y, 1)` with x = 0..n-1: the least-squares line (slope, intercept). */
export function polyfitLine(y: NumArray): { slope: number; intercept: number } {
  const n = y.length;
  const xm = (n - 1) / 2;
  let ym = 0;
  for (let i = 0; i < n; i++) ym += y[i] as number;
  ym /= n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - xm;
    sxy += dx * ((y[i] as number) - ym);
    sxx += dx * dx;
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  return { slope, intercept: ym - slope * xm };
}

/** "reflect" extension: d c b a | a b c d | d c b a (the edge sample repeated). */
export function reflect(i: number, n: number): number {
  if (n === 1) return 0;
  const period = 2 * n;
  let m = i % period;
  if (m < 0) m += period;
  return m < n ? m : period - 1 - m;
}

/** "reflect_101" extension: d c b | a b c d | c b a (the edge sample not repeated), as OpenCV's default border. */
export function reflect101(i: number, n: number): number {
  if (n === 1) return 0;
  const period = 2 * n - 2;
  let m = i % period;
  if (m < 0) m += period;
  return m < n ? m : period - m;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** A measurement to a [low, high] score through a sigmoid (`scoring._sigmoid_score`). */
export function sigmoidScore(
  value: number,
  midpoint: number,
  steepness: number,
  low = 0.1,
  high = 0.85,
  invert = false,
): number {
  let x = steepness * (value - midpoint);
  if (invert) x = -x;
  // a NaN measurement (a constant residual's correlation) reads as the high end, 20
  x = Number.isNaN(x) ? 20 : Math.max(-20, Math.min(20, x));
  return low + (high - low) * (1 / (1 + Math.exp(-x)));
}
