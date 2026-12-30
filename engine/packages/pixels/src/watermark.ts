// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The text watermark: text laid over the image at one of seven positions, with opacity and a
// rotation about the image's centre. The text is rendered by libvips (Pango); the glyph shapes and the anti-aliasing
// differ from FreeType's, which the reference output used (class V, accepted.json). The font is the bundled DejaVu Sans
// 2.37 (`assets/DejaVuSans.ttf`, SHA-256 pinned below, licence beside it), loaded by path and checked before use, so
// the result does not depend on the fonts a machine has installed.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp, { type OutputInfo } from 'sharp';
import type { Raster } from './types.js';
import { bytes, configureSharp, div255, splitAlpha } from './raster.js';
import { StepError } from './types.js';
import { getLimits } from './limits.js';
import { stripControls } from './util.js';
import { fontconfigRefusal, fontconfigXml, hasEngineFontconfig } from './fontconfig.js';

/** DejaVu Sans 2.37 (dejavu-fonts-ttf 2.37.3). The licence text is `assets/DejaVuSans-LICENSE.txt`. */
export const FONT_SHA256 = '7da195a74c55bef988d0d48f9508bd5d849425c1770dba5d7bfc6ce9ed848954';

let fontFile = fileURLToPath(new URL('../assets/DejaVuSans.ttf', import.meta.url));
let fontChecked: string | null = null;

/** Where the packaged app keeps the font (`extraResources`); the file is checked against `FONT_SHA256`. */
export function setFontPath(file: string): void {
  fontFile = file;
  fontChecked = null;
}

/** The font's path, after checking its hash once. */
export function fontPath(): string {
  if (fontChecked !== fontFile) {
    const sum = createHash('sha256').update(readFileSync(fontFile)).digest('hex');
    if (sum !== FONT_SHA256)
      throw new StepError('The watermark font file is not the pinned DejaVu Sans 2.37.');
    fontChecked = fontFile;
  }
  return fontFile;
}

export { fontconfigRefusal, fontconfigXml, hasEngineFontconfig } from './fontconfig.js';

let fontconfigReady = false;

/**
 * Makes sure libvips' fontconfig runs on the engine's configuration (`fontconfigXml`) before the first text render;
 * fontconfig reads `FONTCONFIG_FILE` once, when Pango first asks for a font.
 *
 * - **A process started with the engine's configuration** (every `pipeline` worker: the procs spawner writes it into
 *   the worker's folder and sets `FONTCONFIG_FILE` at spawn; the Vitest setup does the same for test processes) keeps
 *   it, on every OS.
 * - **Otherwise, on Linux and macOS,** the configuration is written to this process's own folder (`mkdtemp`, removed
 *   at exit) and `process.env` pointed at it, which replaces whatever the caller's environment said.
 * - **Otherwise, on Windows,** the text is refused (`fontconfigRefusal`): fontconfig there reads the C runtime's copy
 *   of the environment taken at start, which `process.env` cannot change.
 */
export function useOwnFontconfig(): void {
  if (fontconfigReady) return;
  const refusal = fontconfigRefusal(process.platform, process.env);
  if (refusal) throw new StepError(refusal);
  // Pango's fontconfig font map, read when the first text is laid out. macOS defaults to CoreText, which ignores the
  // configuration and the bundled font file and draws Helvetica (measured: every family name gave the same glyphs).
  if (process.platform !== 'win32') process.env['PANGOCAIRO_BACKEND'] = 'fc';
  if (!hasEngineFontconfig(process.env)) {
    const dir = mkdtempSync(path.join(tmpdir(), 'imageprep-fc-'));
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'fonts.conf');
    writeFileSync(file, fontconfigXml(dir), { flag: 'wx', mode: 0o600 });
    process.env['FONTCONFIG_FILE'] = file;
    delete process.env['FONTCONFIG_PATH'];
    delete process.env['FONTCONFIG_SYSROOT'];
  }
  fontconfigReady = true;
}

export const POSITION_MAP: Readonly<Record<string, readonly [number, number]>> = {
  center: [0.5, 0.5],
  top_left: [0.05, 0.05],
  top_right: [0.95, 0.05],
  bottom_left: [0.05, 0.95],
  bottom_right: [0.95, 0.95],
  top_center: [0.5, 0.05],
  bottom_center: [0.5, 0.95],
};

export interface WatermarkOptions {
  text: string;
  position?: string;
  /** 0 to 1. */
  opacity?: number;
  /** Pixels; null is 3% of the shortest side (at least 12). */
  fontSize?: number | null;
  colour?: readonly number[];
  /** Degrees, counter-clockwise, about the image's centre. */
  rotation?: number;
}

/**
 * The most code points the text may have (code points, not JavaScript's `.length`, which counts UTF-16 units).
 * The same bound as a preset's text; a longer inline text in a job is refused here (accepted.json A-P06): the overlay
 * is rendered at the text's own size, so its length bounds the memory.
 */
export const MAX_WATERMARK_CHARS = 200;

/**
 * Code points in `text`, counted one by one and only up to `stopAfter + 1`: a long string is never spread into an
 * array (a lone surrogate counts as one).
 */
export function countCodePoints(text: string, stopAfter: number): number {
  let n = 0;
  for (let i = 0; i < text.length && n <= stopAfter; n++) {
    const c = text.charCodeAt(i);
    i += c >= 0xd800 && c <= 0xdbff && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00 ? 2 : 1;
  }
  return n;
}

/**
 * The overlay's area is refused past twice the pixel limit, the decompression-bomb bound for the text's bitmap. A
 * first, free estimate at one em per code point and 1.25 em a line.
 */
export function overlayTooLarge(codePoints: number, size: number): boolean {
  return codePoints * size * size * 1.25 > 2 * getLimits().maxPixels;
}

/** The size the text is measured at before a larger render. */
export const MEASURE_SIZE = 16;

/**
 * The overlay's area at `size`, predicted from a render at `MEASURE_SIZE`: one em a code point does not bound the
 * text (a code point past U+FFFF that DejaVu lacks is drawn as a six-digit hex box 1.37 em wide; combining marks
 * stacked on one base make a line tens of em tall), so the text is laid out small (with no hinting it scales linearly)
 * and the result scaled, with one more em each way for rounding. It refuses most bombs before the full render, but it
 * is NOT an upper bound: advances round to whole pixels at 16 px, so `'l' x 100 + 'a' + U+0301 x 99` predicts 0.90 to
 * 0.92 of the real area at 17 to 29 px. `textWatermark` therefore checks the rendered overlay too.
 */
export function predictedArea(small: { width: number; height: number }, size: number): number {
  const k = size / MEASURE_SIZE;
  return (small.width + MEASURE_SIZE) * k * ((small.height + MEASURE_SIZE) * k);
}

/** Control characters and lone surrogates out: what is left is only ever text to Pango. */
function cleanText(text: string): string {
  return stripControls(text)
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .trim();
}

/** `int(opacity * 255)`, clamped to 0..255 (NaN is 0). */
export function alpha8(opacity: number): number {
  return Number.isFinite(opacity) ? Math.trunc(Math.max(0, Math.min(1, opacity)) * 255) : 0;
}

const escapeMarkup = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hex2 = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');

interface Overlay {
  width: number;
  height: number;
  /** Straight (non-premultiplied) RGBA. */
  data: Uint8Array;
}

/** The text as an RGBA overlay at `opacity`; its size is the text's. */
async function renderText(
  text: string,
  size: number,
  colour: readonly number[],
  opacity: number,
): Promise<Overlay> {
  configureSharp();
  useOwnFontconfig();
  // the alpha is int(opacity * 255); Pango takes 16 bits: that value times 257
  const alpha = alpha8(opacity) * 257;
  const fg = `#${hex2(colour[0] ?? 255)}${hex2(colour[1] ?? 255)}${hex2(colour[2] ?? 255)}`;
  const markup = `<span foreground="${fg}" alpha="${alpha}">${escapeMarkup(text)}</span>`;
  let rendered: { data: Buffer; info: OutputInfo };
  try {
    rendered = await sharp({
      text: {
        text: markup,
        font: `DejaVu Sans ${size}`,
        fontfile: fontPath(),
        rgba: true,
        dpi: 72,
      },
    })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch (error) {
    // cairo refuses a surface over 32,767 px a side
    if (/too big/.test((error as Error).message))
      throw new StepError(`The watermark text at ${size} px is too large to draw.`);
    throw error;
  }
  const { data, info } = rendered;
  // libvips returns premultiplied-free RGBA for rgba text; keep it as is
  return {
    width: info.width,
    height: info.height,
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
  };
}

/** `Image.alpha_composite`-style "over" of an RGBA overlay onto an RGBA base at (left, top), in place. */
function overInto(
  base: Uint8Array,
  bw: number,
  bh: number,
  o: Overlay,
  left: number,
  top: number,
): void {
  for (let y = 0; y < o.height; y++) {
    const by = top + y;
    if (by < 0 || by >= bh) continue;
    for (let x = 0; x < o.width; x++) {
      const bx = left + x;
      if (bx < 0 || bx >= bw) continue;
      const s = (y * o.width + x) * 4;
      const sa = o.data[s + 3]!;
      if (sa === 0) continue;
      const d = (by * bw + bx) * 4;
      const da = base[d + 3]!;
      if (sa === 255 || da === 0) {
        base[d] = o.data[s]!;
        base[d + 1] = o.data[s + 1]!;
        base[d + 2] = o.data[s + 2]!;
        base[d + 3] = sa;
        continue;
      }
      const outA = sa + div255(da * (255 - sa));
      for (let k = 0; k < 3; k++) {
        const sc = o.data[s + k]! * sa;
        const dc = div255(base[d + k]! * da) * (255 - sa);
        base[d + k] = Math.min(255, Math.round((sc + dc) / outA));
      }
      base[d + 3] = outA;
    }
  }
}

/** `text_watermark`: an RGB source stays RGB; an RGBA source stays RGBA. */
export async function textWatermark(r: Raster, options: WatermarkOptions): Promise<Raster> {
  if (!options.text) return r;
  const codePoints = countCodePoints(options.text, MAX_WATERMARK_CHARS);
  if (codePoints > MAX_WATERMARK_CHARS) {
    throw new StepError(`The watermark text is longer than ${MAX_WATERMARK_CHARS} characters.`);
  }
  const w = r.width;
  const h = r.height;
  // `max(12, floor(min(w, h) / 30))`, with no ceiling: the image limits bound it (333 px at 10,000 px a side)
  const size = options.fontSize ?? Math.max(12, Math.floor(Math.min(w, h) / 30));
  if (!(Number.isFinite(size) && size >= 1)) {
    throw new StepError('The watermark font size must be at least 1 px.');
  }
  const tooLarge = () =>
    new StepError(
      `The watermark text at ${size} px is too large to draw (${codePoints} characters).`,
    );
  if (overlayTooLarge(codePoints, size)) throw tooLarge();
  const text = cleanText(options.text);
  if (!text || alpha8(options.opacity ?? 0.5) === 0) return r; // nothing is drawn
  const colour = options.colour ?? [255, 255, 255];
  if (size > MEASURE_SIZE) {
    const small = await renderText(text, MEASURE_SIZE, colour, 1);
    if (predictedArea(small, size) > 2 * getLimits().maxPixels) throw tooLarge();
  }
  const overlay = await renderText(text, size, colour, options.opacity ?? 0.5);
  // The measure is an early refusal, not a bound: at 16 px advances are whole pixels ('l' is 4.45 px, drawn as 4), so a
  // long run of narrow glyphs is under-measured by up to about a tenth. The real overlay is the check.
  if (overlay.width * overlay.height > 2 * getLimits().maxPixels) throw tooLarge();
  const name = options.position ?? 'bottom_right';
  // An unknown name is the bottom right corner, (0.95, 0.95); never a prototype member
  const [px, py] = Object.hasOwn(POSITION_MAP, name) ? POSITION_MAP[name]! : [0.95, 0.95];
  const left = Math.trunc(px * w - overlay.width * px);
  const top = Math.trunc(py * h - overlay.height * py);

  // The base as RGBA (alpha 255 for an RGB source)
  const base = new Uint8Array(w * h * 4);
  const src = bytes(r);
  if (r.channels === 4) {
    base.set(src);
  } else {
    for (let i = 0, j = 0; i < w * h; i++, j += 3) {
      base[i * 4] = src[j]!;
      base[i * 4 + 1] = src[j + 1]!;
      base[i * 4 + 2] = src[j + 2]!;
      base[i * 4 + 3] = 255;
    }
  }
  const rotation = options.rotation ?? 0;
  if (rotation === 0) {
    overInto(base, w, h, overlay, left, top);
  } else {
    // The whole layer turns about the image's centre (a bicubic rotation, no expand)
    const layer = new Uint8Array(w * h * 4);
    overInto(layer, w, h, overlay, left, top);
    const turned = await sharp(Buffer.from(layer.buffer), {
      raw: { width: w, height: h, channels: 4 },
    })
      .rotate(-rotation, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const cl = Math.floor((turned.info.width - w) / 2);
    const ct = Math.floor((turned.info.height - h) / 2);
    const cropped: Overlay = { width: w, height: h, data: new Uint8Array(w * h * 4) };
    for (let y = 0; y < h; y++) {
      const from = ((ct + y) * turned.info.width + cl) * 4;
      cropped.data.set(turned.data.subarray(from, from + w * 4), y * w * 4);
    }
    overInto(base, w, h, cropped, 0, 0);
  }
  const out: Raster = { ...r, channels: 4, data: base };
  return r.channels === 4 ? out : splitAlpha(out).rgb;
}
