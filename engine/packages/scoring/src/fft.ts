// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The FFT kit: what `np.fft.fft2`, `ifft2`, `fftshift` and `ifftshift` give the scorer, for any size.
// A mixed-radix Stockham transform (radices 4, 2 and the odd primes up to 31, one generic butterfly for the odd ones) and Bluestein's
// chirp-z for a length with a larger prime factor. 1-D transforms work on Float64 buffers; `fft2Planes` runs the 2-D
// transform in place over float32 real and imaginary planes, one row, then one block of columns, at a time, so the
// memory is the two planes (8 B/px) plus a few rows.

function factorize(n: number): number[] | null {
  const factors: number[] = [];
  let m = n;
  while (m % 4 === 0) {
    factors.push(4);
    m /= 4;
  }
  for (const p of [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31]) {
    while (m % p === 0) {
      factors.push(p);
      m /= p;
    }
  }
  return m === 1 ? factors : null;
}

interface RootTable {
  cos: Float64Array;
  sin: Float64Array;
  ar: Float64Array;
  ai: Float64Array;
  dr: Float64Array;
  di: Float64Array;
}

function nextPow2(n: number): number {
  let m = 1;
  while (m < n) m <<= 1;
  return m;
}

/** A transform of one length. `forward` and `inverse` work in place on two Float64Arrays of that length. */
export class Fft {
  readonly n: number;
  private readonly factors: number[] | null;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly yr: Float64Array;
  private readonly yi: Float64Array;
  private blue: {
    m: number;
    inner: Fft;
    chirpRe: Float64Array;
    chirpIm: Float64Array;
    bRe: Float64Array;
    bIm: Float64Array;
    aRe: Float64Array;
    aIm: Float64Array;
  } | null = null;

  constructor(n: number) {
    if (!Number.isInteger(n) || n < 1)
      throw new RangeError('FFT length must be a positive integer');
    this.n = n;
    this.factors = factorize(n);
    this.cos = new Float64Array(n);
    this.sin = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      this.cos[i] = Math.cos(a);
      this.sin[i] = Math.sin(a);
    }
    this.yr = new Float64Array(n);
    this.yi = new Float64Array(n);
    if (!this.factors) this.initBluestein();
  }

  private initBluestein(): void {
    const n = this.n;
    const m = nextPow2(2 * n - 1);
    const chirpRe = new Float64Array(n);
    const chirpIm = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      const a = (Math.PI * ((k * k) % (2 * n))) / n;
      chirpRe[k] = Math.cos(a);
      chirpIm[k] = -Math.sin(a);
    }
    const inner = new Fft(m);
    const bRe = new Float64Array(m);
    const bIm = new Float64Array(m);
    bRe[0] = chirpRe[0] as number;
    bIm[0] = -(chirpIm[0] as number);
    for (let k = 1; k < n; k++) {
      bRe[k] = bRe[m - k] = chirpRe[k] as number;
      bIm[k] = bIm[m - k] = -(chirpIm[k] as number);
    }
    inner.forward(bRe, bIm);
    this.blue = {
      m,
      inner,
      chirpRe,
      chirpIm,
      bRe,
      bIm,
      aRe: new Float64Array(m),
      aIm: new Float64Array(m),
    };
  }

  /** In place, no scaling: X_k = sum x_j exp(-2 pi i jk / n). */
  forward(re: Float64Array, im: Float64Array): void {
    if (this.n === 1) return;
    if (this.blue) this.bluestein(re, im);
    else this.stockham(re, im);
  }

  /** In place, scaled by 1/n. */
  inverse(re: Float64Array, im: Float64Array): void {
    this.forward(im, re); // swap the parts: conj(fft(conj x)) without the conjugations
    const s = 1 / this.n;
    for (let i = 0; i < this.n; i++) {
      re[i] = (re[i] as number) * s;
      im[i] = (im[i] as number) * s;
    }
  }

  private bluestein(re: Float64Array, im: Float64Array): void {
    const b = this.blue!;
    const n = this.n;
    const { aRe, aIm } = b;
    aRe.fill(0);
    aIm.fill(0);
    for (let k = 0; k < n; k++) {
      const cr = b.chirpRe[k] as number;
      const ci = b.chirpIm[k] as number;
      const xr = re[k] as number;
      const xi = im[k] as number;
      aRe[k] = xr * cr - xi * ci;
      aIm[k] = xr * ci + xi * cr;
    }
    b.inner.forward(aRe, aIm);
    for (let k = 0; k < b.m; k++) {
      const ar = aRe[k] as number;
      const ai = aIm[k] as number;
      const br = b.bRe[k] as number;
      const bi = b.bIm[k] as number;
      aRe[k] = ar * br - ai * bi;
      aIm[k] = ar * bi + ai * br;
    }
    b.inner.inverse(aRe, aIm);
    for (let k = 0; k < n; k++) {
      const cr = b.chirpRe[k] as number;
      const ci = b.chirpIm[k] as number;
      const ar = aRe[k] as number;
      const ai = aIm[k] as number;
      re[k] = ar * cr - ai * ci;
      im[k] = ar * ci + ai * cr;
    }
  }

  private readonly rootTables = new Map<number, RootTable>();

  private roots(r: number): RootTable {
    let table = this.rootTables.get(r);
    if (!table) {
      table = {
        cos: Float64Array.from({ length: r }, (_, j) => Math.cos((2 * Math.PI * j) / r)),
        sin: Float64Array.from({ length: r }, (_, j) => Math.sin((2 * Math.PI * j) / r)),
        ar: new Float64Array(r),
        ai: new Float64Array(r),
        dr: new Float64Array(r),
        di: new Float64Array(r),
      };
      this.rootTables.set(r, table);
    }
    return table;
  }

  private stockham(re: Float64Array, im: Float64Array): void {
    const n = this.n;
    let xr = re;
    let xi = im;
    let yr = this.yr;
    let yi = this.yi;
    const cosT = this.cos;
    const sinT = this.sin;
    let len = n;
    let s = 1;
    for (const r of this.factors!) {
      const m = len / r;
      const step = n / len; // twiddle table stride for exp(-2 pi i p k / len)
      if (r === 2) {
        for (let p = 0; p < m; p++) {
          const wc = cosT[p * step] as number;
          const ws = sinT[p * step] as number;
          for (let q = 0; q < s; q++) {
            const i0 = q + s * p;
            const i1 = q + s * (p + m);
            const ar = xr[i0] as number;
            const ai = xi[i0] as number;
            const br = xr[i1] as number;
            const bi = xi[i1] as number;
            const o0 = q + s * (2 * p);
            yr[o0] = ar + br;
            yi[o0] = ai + bi;
            const dr = ar - br;
            const di = ai - bi;
            yr[o0 + s] = dr * wc + di * ws;
            yi[o0 + s] = di * wc - dr * ws;
          }
        }
      } else if (r === 4) {
        for (let p = 0; p < m; p++) {
          const w1c = cosT[p * step] as number;
          const w1s = sinT[p * step] as number;
          const w2c = cosT[(2 * p * step) % n] as number;
          const w2s = sinT[(2 * p * step) % n] as number;
          const w3c = cosT[(3 * p * step) % n] as number;
          const w3s = sinT[(3 * p * step) % n] as number;
          for (let q = 0; q < s; q++) {
            const i0 = q + s * p;
            const a0r = xr[i0] as number;
            const a0i = xi[i0] as number;
            const a1r = xr[i0 + s * m] as number;
            const a1i = xi[i0 + s * m] as number;
            const a2r = xr[i0 + 2 * s * m] as number;
            const a2i = xi[i0 + 2 * s * m] as number;
            const a3r = xr[i0 + 3 * s * m] as number;
            const a3i = xi[i0 + 3 * s * m] as number;
            const t0r = a0r + a2r;
            const t0i = a0i + a2i;
            const t1r = a0r - a2r;
            const t1i = a0i - a2i;
            const t2r = a1r + a3r;
            const t2i = a1i + a3i;
            const t3r = a1i - a3i; // -i (a1 - a3) = (a1i - a3i) + i (a3r - a1r)
            const t3i = a3r - a1r;
            const o = q + s * (4 * p);
            yr[o] = t0r + t2r;
            yi[o] = t0i + t2i;
            let zr = t1r + t3r;
            let zi = t1i + t3i;
            yr[o + s] = zr * w1c + zi * w1s;
            yi[o + s] = zi * w1c - zr * w1s;
            zr = t0r - t2r;
            zi = t0i - t2i;
            yr[o + 2 * s] = zr * w2c + zi * w2s;
            yi[o + 2 * s] = zi * w2c - zr * w2s;
            zr = t1r - t3r;
            zi = t1i - t3i;
            yr[o + 3 * s] = zr * w3c + zi * w3s;
            yi[o + 3 * s] = zi * w3c - zr * w3s;
          }
        }
      } else if (r === 3) {
        const S = Math.sqrt(3) / 2;
        for (let p = 0; p < m; p++) {
          const t1 = p * step;
          const t2 = (2 * t1) % n;
          const w1c = cosT[t1] as number;
          const w1s = sinT[t1] as number;
          const w2c = cosT[t2] as number;
          const w2s = sinT[t2] as number;
          for (let q = 0; q < s; q++) {
            const i0 = q + s * p;
            const a0r = xr[i0] as number;
            const a0i = xi[i0] as number;
            const a1r = xr[i0 + s * m] as number;
            const a1i = xi[i0 + s * m] as number;
            const a2r = xr[i0 + 2 * s * m] as number;
            const a2i = xi[i0 + 2 * s * m] as number;
            const ur = a1r + a2r;
            const ui = a1i + a2i;
            const vr = S * (a1r - a2r);
            const vi = S * (a1i - a2i);
            const tr = a0r - 0.5 * ur;
            const ti = a0i - 0.5 * ui;
            const o = q + s * (3 * p);
            yr[o] = a0r + ur;
            yi[o] = a0i + ui;
            const x1r = tr + vi;
            const x1i = ti - vr;
            yr[o + s] = x1r * w1c + x1i * w1s;
            yi[o + s] = x1i * w1c - x1r * w1s;
            const x2r = tr - vi;
            const x2i = ti + vr;
            yr[o + 2 * s] = x2r * w2c + x2i * w2s;
            yi[o + 2 * s] = x2i * w2c - x2r * w2s;
          }
        }
      } else if (r === 5) {
        const c1 = Math.cos((2 * Math.PI) / 5);
        const c2 = Math.cos((4 * Math.PI) / 5);
        const s1 = Math.sin((2 * Math.PI) / 5);
        const s2 = Math.sin((4 * Math.PI) / 5);
        for (let p = 0; p < m; p++) {
          const tw = [1, 2, 3, 4].map((k) => (k * p * step) % n);
          const wc = tw.map((t) => cosT[t] as number);
          const ws = tw.map((t) => sinT[t] as number);
          for (let q = 0; q < s; q++) {
            const i0 = q + s * p;
            const a0r = xr[i0] as number;
            const a0i = xi[i0] as number;
            const a1r = xr[i0 + s * m] as number;
            const a1i = xi[i0 + s * m] as number;
            const a2r = xr[i0 + 2 * s * m] as number;
            const a2i = xi[i0 + 2 * s * m] as number;
            const a3r = xr[i0 + 3 * s * m] as number;
            const a3i = xi[i0 + 3 * s * m] as number;
            const a4r = xr[i0 + 4 * s * m] as number;
            const a4i = xi[i0 + 4 * s * m] as number;
            const b1r = a1r + a4r;
            const b1i = a1i + a4i;
            const b2r = a2r + a3r;
            const b2i = a2i + a3i;
            const d1r = a1r - a4r;
            const d1i = a1i - a4i;
            const d2r = a2r - a3r;
            const d2i = a2i - a3i;
            const t1r = a0r + c1 * b1r + c2 * b2r;
            const t1i = a0i + c1 * b1i + c2 * b2i;
            const t2r = a0r + c2 * b1r + c1 * b2r;
            const t2i = a0i + c2 * b1i + c1 * b2i;
            const u1r = s1 * d1r + s2 * d2r;
            const u1i = s1 * d1i + s2 * d2i;
            const u2r = s2 * d1r - s1 * d2r;
            const u2i = s2 * d1i - s1 * d2i;
            const o = q + s * (5 * p);
            yr[o] = a0r + b1r + b2r;
            yi[o] = a0i + b1i + b2i;
            // X1 = t1 - i u1, X4 = t1 + i u1, X2 = t2 - i u2, X3 = t2 + i u2; then the twiddle of each
            let xr_ = t1r + u1i;
            let xi_ = t1i - u1r;
            yr[o + s] = xr_ * (wc[0] as number) + xi_ * (ws[0] as number);
            yi[o + s] = xi_ * (wc[0] as number) - xr_ * (ws[0] as number);
            xr_ = t2r + u2i;
            xi_ = t2i - u2r;
            yr[o + 2 * s] = xr_ * (wc[1] as number) + xi_ * (ws[1] as number);
            yi[o + 2 * s] = xi_ * (wc[1] as number) - xr_ * (ws[1] as number);
            xr_ = t2r - u2i;
            xi_ = t2i + u2r;
            yr[o + 3 * s] = xr_ * (wc[2] as number) + xi_ * (ws[2] as number);
            yi[o + 3 * s] = xi_ * (wc[2] as number) - xr_ * (ws[2] as number);
            xr_ = t1r - u1i;
            xi_ = t1i + u1r;
            yr[o + 4 * s] = xr_ * (wc[3] as number) + xi_ * (ws[3] as number);
            yi[o + 4 * s] = xi_ * (wc[3] as number) - xr_ * (ws[3] as number);
          }
        }
      } else {
        // any other prime up to 31: the r-point DFT by the symmetric pairs (a_j + a_{r-j}, a_j - a_{r-j}), half the products
        const table = this.roots(r);
        const rc = table.cos;
        const rs = table.sin;
        const br = table.ar;
        const bi = table.ai;
        const dr = table.dr;
        const di = table.di;
        const half = (r - 1) >> 1;
        for (let p = 0; p < m; p++) {
          const dt = p * step;
          for (let q = 0; q < s; q++) {
            const i0 = q + s * p;
            const a0r = xr[i0] as number;
            const a0i = xi[i0] as number;
            let sumR = a0r;
            let sumI = a0i;
            for (let j = 1; j <= half; j++) {
              const ir = xr[i0 + j * s * m] as number;
              const ii = xi[i0 + j * s * m] as number;
              const jr = xr[i0 + (r - j) * s * m] as number;
              const ji = xi[i0 + (r - j) * s * m] as number;
              br[j] = ir + jr;
              bi[j] = ii + ji;
              dr[j] = ir - jr;
              di[j] = ii - ji;
              sumR += br[j] as number;
              sumI += bi[j] as number;
            }
            const o = q + s * (r * p);
            yr[o] = sumR;
            yi[o] = sumI;
            let t = dt;
            for (let k = 1; k <= half; k++) {
              let tr = a0r;
              let ti = a0i;
              let ur = 0;
              let ui = 0;
              let idx = 0;
              for (let j = 1; j <= half; j++) {
                idx += k;
                if (idx >= r) idx -= r;
                const c = rc[idx] as number;
                const sn = rs[idx] as number;
                tr += (br[j] as number) * c;
                ti += (bi[j] as number) * c;
                ur += (dr[j] as number) * sn;
                ui += (di[j] as number) * sn;
              }
              // X_k = (tr + ui, ti - ur), X_{r-k} = (tr - ui, ti + ur), each times its twiddle
              const wc = cosT[t] as number;
              const ws = sinT[t] as number;
              const x1r = tr + ui;
              const x1i = ti - ur;
              yr[o + k * s] = x1r * wc + x1i * ws;
              yi[o + k * s] = x1i * wc - x1r * ws;
              // the twiddle of output r - k is exp(-2 pi i p (r - k) / len): its own exact table index
              const tt = (p * (r - k) * step) % n;
              const wc2 = cosT[tt] as number;
              const ws2 = sinT[tt] as number;
              const x2r = tr - ui;
              const x2i = ti + ur;
              yr[o + (r - k) * s] = x2r * wc2 + x2i * ws2;
              yi[o + (r - k) * s] = x2i * wc2 - x2r * ws2;
              t += dt;
              if (t >= n) t -= n;
            }
          }
        }
      }
      [xr, yr] = [yr, xr];
      [xi, yi] = [yi, xi];
      len = m;
      s *= r;
    }
    if (xr !== re) {
      re.set(xr);
      im.set(xi);
    }
  }
}

const planCache = new Map<number, Fft>();

/** A shared plan for length `n` (plans hold scratch buffers: one user at a time, as this module's callers are). */
export function planFor(n: number): Fft {
  let plan = planCache.get(n);
  if (!plan) {
    if (planCache.size > 8) planCache.clear();
    plan = new Fft(n);
    planCache.set(n, plan);
  }
  return plan;
}

export function fft1d(re: Float64Array, im: Float64Array, inverse = false): void {
  const plan = planFor(re.length);
  if (inverse) plan.inverse(re, im);
  else plan.forward(re, im);
}

const COLUMN_BLOCK = 16;

export interface Fft2Options {
  /** The imaginary plane is zero (a real image): two rows go through one complex transform. Forward only. */
  realInput?: boolean;
  /** Only the real part of the result is wanted (`np.real(ifft2(...))`): two rows go through one transform. Inverse only. */
  realOutput?: boolean;
}

/**
 * The 2-D transform of `height` x `width` planes (`re`, `im`), in place, unscaled forward and scaled by 1/(h*w) inverse
 * (`np.fft.fft2` and `ifft2`). The planes are float32: every 1-D transform runs in float64 and is stored back once per
 * pass. Forward is rows then columns, inverse columns then rows. With `realInput`, pairs of rows share one transform (the
 * spectrum of a real row is Hermitian: A = (Z + conj Z') / 2, B = (Z - conj Z') / 2i); with `realOutput` the last row pass
 * keeps only each row's Hermitian part, which is what the real part of its inverse is, and packs two rows into one. After
 * a `realOutput` inverse the imaginary plane is zero.
 */
export function fft2Planes(
  re: Float32Array,
  im: Float32Array,
  height: number,
  width: number,
  inverse: boolean,
  options: Fft2Options = {},
): void {
  const rows = (): void => {
    const plan = planFor(width);
    const ar = new Float64Array(width);
    const ai = new Float64Array(width);
    const br = new Float64Array(width);
    const bi = new Float64Array(width);
    const paired = inverse ? options.realOutput === true : options.realInput === true;
    let y = 0;
    for (; paired && y + 1 < height; y += 2) {
      const o = y * width;
      const o2 = o + width;
      if (!inverse) {
        // two real rows as one complex row, then split the spectrum
        for (let x = 0; x < width; x++) {
          ar[x] = re[o + x] as number;
          ai[x] = re[o2 + x] as number;
        }
        plan.forward(ar, ai);
        for (let k = 0; k < width; k++) {
          const nk = k === 0 ? 0 : width - k;
          const zr = ar[k] as number;
          const zi = ai[k] as number;
          const yr = ar[nk] as number;
          const yi = ai[nk] as number;
          br[k] = (zr + yr) / 2; // row y: real
          bi[k] = (zi - yi) / 2; // row y: imaginary
          re[o2 + k] = (zi + yi) / 2; // row y + 1
          im[o2 + k] = -(zr - yr) / 2;
        }
        for (let k = 0; k < width; k++) {
          re[o + k] = br[k] as number;
          im[o + k] = bi[k] as number;
        }
      } else {
        // the Hermitian parts of two spectra, packed as H_a + i H_b, one inverse transform: real part a, imaginary part b
        for (let k = 0; k < width; k++) {
          const nk = k === 0 ? 0 : width - k;
          const har = ((re[o + k] as number) + (re[o + nk] as number)) / 2;
          const hai = ((im[o + k] as number) - (im[o + nk] as number)) / 2;
          const hbr = ((re[o2 + k] as number) + (re[o2 + nk] as number)) / 2;
          const hbi = ((im[o2 + k] as number) - (im[o2 + nk] as number)) / 2;
          ar[k] = har - hbi;
          ai[k] = hai + hbr;
        }
        plan.inverse(ar, ai);
        for (let x = 0; x < width; x++) {
          re[o + x] = ar[x] as number;
          re[o2 + x] = ai[x] as number;
          im[o + x] = 0;
          im[o2 + x] = 0;
        }
      }
    }
    for (; y < height; y++) {
      const o = y * width;
      for (let x = 0; x < width; x++) {
        ar[x] = re[o + x] as number;
        ai[x] = im[o + x] as number;
      }
      if (inverse) plan.inverse(ar, ai);
      else plan.forward(ar, ai);
      for (let x = 0; x < width; x++) {
        re[o + x] = ar[x] as number;
        im[o + x] = inverse && options.realOutput ? 0 : (ai[x] as number);
      }
    }
  };
  const columns = (): void => {
    const plan = planFor(height);
    const cr = Array.from({ length: COLUMN_BLOCK }, () => new Float64Array(height));
    const ci = Array.from({ length: COLUMN_BLOCK }, () => new Float64Array(height));
    for (let x0 = 0; x0 < width; x0 += COLUMN_BLOCK) {
      const b = Math.min(COLUMN_BLOCK, width - x0);
      for (let y = 0; y < height; y++) {
        const o = y * width + x0;
        for (let j = 0; j < b; j++) {
          (cr[j] as Float64Array)[y] = re[o + j] as number;
          (ci[j] as Float64Array)[y] = im[o + j] as number;
        }
      }
      for (let j = 0; j < b; j++) {
        if (inverse) plan.inverse(cr[j] as Float64Array, ci[j] as Float64Array);
        else plan.forward(cr[j] as Float64Array, ci[j] as Float64Array);
      }
      for (let y = 0; y < height; y++) {
        const o = y * width + x0;
        for (let j = 0; j < b; j++) {
          re[o + j] = (cr[j] as Float64Array)[y] as number;
          im[o + j] = (ci[j] as Float64Array)[y] as number;
        }
      }
    }
  };
  if (inverse) {
    columns();
    rows();
  } else {
    rows();
    columns();
  }
}

/** The 2-D transform in float64 (`np.fft.fft2`) for small planes such as the scorer's 512 x 512 crop; in place. */
export function fft2Float64(
  re: Float64Array,
  im: Float64Array,
  height: number,
  width: number,
  inverse = false,
): void {
  const rowPlan = planFor(width);
  const rr = new Float64Array(width);
  const ri = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    rr.set(re.subarray(y * width, y * width + width));
    ri.set(im.subarray(y * width, y * width + width));
    if (inverse) rowPlan.inverse(rr, ri);
    else rowPlan.forward(rr, ri);
    re.set(rr, y * width);
    im.set(ri, y * width);
  }
  const colPlan = planFor(height);
  const cr = new Float64Array(height);
  const ci = new Float64Array(height);
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      cr[y] = re[y * width + x] as number;
      ci[y] = im[y * width + x] as number;
    }
    if (inverse) colPlan.inverse(cr, ci);
    else colPlan.forward(cr, ci);
    for (let y = 0; y < height; y++) {
      re[y * width + x] = cr[y] as number;
      im[y * width + x] = ci[y] as number;
    }
  }
}

/** The index in the unshifted spectrum of the shifted position `i` (`np.fft.fftshift` for `n`): `(i + n - n//2) % n`. */
export function unshiftedIndex(i: number, n: number): number {
  return (i + n - (n >> 1)) % n;
}
