// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Resize and the aspect-ratio crop. Sizes are rounded half to even (`roundHalfEven`); the pixels come from libvips, whose
// enlargement is not Lanczos (accepted.json).
import type { KernelEnum, Sharp } from 'sharp';
import type { Raster } from './types.js';
import { StepError } from './types.js';
import { checkOutputSize } from './limits.js';
import { chans, rasterOf, sharpOf } from './raster.js';
import { parseAspectRatio, roundHalfEven } from './util.js';

export { parseAspectRatio };

type Kernel = keyof KernelEnum;

export const RESAMPLING: Readonly<Record<string, Kernel>> = {
  lanczos: 'lanczos3',
  bicubic: 'cubic',
  bilinear: 'linear',
  nearest: 'nearest',
};

export function kernelFor(name: string): Kernel {
  const kernel = RESAMPLING[name.toLowerCase().trim()];
  if (!kernel) {
    throw new StepError(
      `Unknown resampling method '${name}'. Supported: ${JSON.stringify(Object.keys(RESAMPLING))}`,
    );
  }
  return kernel;
}

export interface ResizeOptions {
  width?: number | null;
  height?: number | null;
  mode?: string;
  resampling?: string;
}

export interface ResizeResult {
  raster: Raster;
  /** `fit_down` left the source as it was: the history says `enlarged: false` and `kept`. */
  kept: [number, number] | null;
}

/** Resample to exactly `width` x `height` with `kernel`. */
export async function resample(
  r: Raster,
  width: number,
  height: number,
  kernel: Kernel,
): Promise<Raster> {
  if (width === r.width && height === r.height) return r;
  return rasterOf(sharpOf(r).resize(width, height, { fit: 'fill', kernel }), chans(r), r);
}

/** What a resize will do, worked out from the source size alone (so a decoder can do it while it reads). */
export interface ResizePlan {
  /** `none`: nothing asked; `keep`: fit_down left the source as it was; `resample`: scale to `width` x `height`. */
  kind: 'none' | 'keep' | 'resample';
  width: number;
  height: number;
  kernel: Kernel;
  /** For `fill`: the centered crop of the scaled image. */
  crop: { left: number; top: number; width: number; height: number } | null;
}

/** The size arithmetic of the resize, with its refusals (a result past the limits is refused before allocation). */
export function planResize(srcW: number, srcH: number, options: ResizeOptions): ResizePlan {
  const kernel = kernelFor(options.resampling ?? 'lanczos');
  const mode = options.mode ?? 'fit';
  const check = (w: number, h: number) => checkOutputSize(w, h, `Resize to ${w}x${h}`);
  const scaleTo = (width: number, height: number, crop: ResizePlan['crop'] = null): ResizePlan => ({
    kind: 'resample',
    width,
    height,
    kernel,
    crop,
  });
  let width = options.width || 0;
  let height = options.height || 0;

  if (mode === 'percent') {
    if (!width) {
      throw new StepError(
        "Percent mode requires 'width' as the percentage value (e.g. 50 for 50%).",
      );
    }
    const scale = width / 100;
    const w = Math.max(1, roundHalfEven(srcW * scale));
    const h = Math.max(1, roundHalfEven(srcH * scale));
    check(w, h);
    return scaleTo(w, h);
  }
  if (!width && !height) return { kind: 'none', width: srcW, height: srcH, kernel, crop: null };

  const oneSide = !width || !height;
  if (!width) width = Math.max(1, roundHalfEven(srcW * (height / srcH)));
  if (!height) height = Math.max(1, roundHalfEven(srcH * (width / srcW)));

  if (mode === 'fit' || mode === 'fit_down') {
    let w: number;
    let h: number;
    if (oneSide) {
      // The side asked for, exactly: the other follows the aspect ratio (a responsive breakpoint's width)
      [w, h] = [width, height];
    } else {
      const ratio = Math.min(width / srcW, height / srcH);
      w = Math.max(1, roundHalfEven(srcW * ratio));
      h = Math.max(1, roundHalfEven(srcH * ratio));
    }
    if (mode === 'fit_down' && w >= srcW && h >= srcH) {
      return { kind: 'keep', width: srcW, height: srcH, kernel, crop: null };
    }
    check(w, h);
    return scaleTo(w, h);
  }

  if (mode === 'fill') {
    const ratio = Math.max(width / srcW, height / srcH);
    const w = Math.max(1, roundHalfEven(srcW * ratio));
    const h = Math.max(1, roundHalfEven(srcH * ratio));
    check(w, h); // the intermediate before the crop can be far larger than the target
    return scaleTo(w, h, {
      left: Math.floor((w - width) / 2),
      top: Math.floor((h - height) / 2),
      width,
      height,
    });
  }

  if (mode === 'exact') {
    check(width, height);
    return scaleTo(width, height);
  }
  throw new StepError(
    `Unknown resize mode '${mode}'. Supported: fit, fit_down, fill, exact, percent`,
  );
}

/** Apply a plan to a sharp pipeline (before `.raw()`): the scaling and, for fill, the crop. */
export function applyResize(pipe: Sharp, plan: ResizePlan): Sharp {
  const scaled = pipe.resize(plan.width, plan.height, { fit: 'fill', kernel: plan.kernel });
  return plan.crop ? scaled.extract(plan.crop) : scaled;
}

/** `resize`: modes fit, fit_down, fill, exact and percent; a result past the limits is refused before allocation. */
export async function resize(r: Raster, options: ResizeOptions): Promise<ResizeResult> {
  const plan = planResize(r.width, r.height, options);
  if (plan.kind === 'none') return { raster: r, kept: null };
  if (plan.kind === 'keep') return { raster: r, kept: [r.width, r.height] };
  if (!plan.crop && plan.width === r.width && plan.height === r.height)
    return { raster: r, kept: null };
  return { raster: await rasterOf(applyResize(sharpOf(r), plan), chans(r), r), kept: null };
}

/** The largest centered crop with the given ratio (`crop_mode` "aspect_ratio"); the input when it already fits. */
export function cropToAspectRatio(r: Raster, aspectRatio: string): Raster {
  const [rw, rh] = parseAspectRatio(aspectRatio);
  const target = rw / rh;
  const srcW = r.width;
  const srcH = r.height;
  let cropW: number;
  let cropH: number;
  if (srcW / srcH > target) {
    cropH = srcH;
    cropW = Math.max(1, roundHalfEven(srcH * target));
  } else {
    cropW = srcW;
    cropH = Math.max(1, roundHalfEven(srcW / target));
  }
  cropW = Math.min(cropW, srcW);
  cropH = Math.min(cropH, srcH);
  return cropBox(r, Math.floor((srcW - cropW) / 2), Math.floor((srcH - cropH) / 2), cropW, cropH);
}

/** A copy of a rectangle of the raster (exact). */
export function cropBox(
  r: Raster,
  left: number,
  top: number,
  width: number,
  height: number,
): Raster {
  if (left === 0 && top === 0 && width === r.width && height === r.height) return r;
  const c = r.channels;
  const src = r.data as Uint8Array;
  const out = new Uint8Array(width * height * c);
  for (let y = 0; y < height; y++) {
    const from = ((top + y) * r.width + left) * c;
    out.set(src.subarray(from, from + width * c), y * width * c);
  }
  return { ...r, width, height, data: out };
}
