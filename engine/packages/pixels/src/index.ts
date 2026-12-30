// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/pixels: the package's only public surface. 8-bit RGB or RGBA rasters in the job's working
// colour space; every step returns a new raster.
export * from './types.js';
export { configureSharp, makeRaster, sharpOf, splitAlpha, joinAlpha } from './raster.js';
export * from './limits.js';
export * from './decode.js';
export * from './format.js';
export * from './colour.js';
export * from './orientation.js';
export * from './resize.js';
export * from './canvas.js';
export * from './adjust.js';
export * from './watermark.js';
export * from './compositing.js';
export * from './upscale.js';
export * from './thumbnails.js';
export * from './strips.js';
export * from './rng.js';
export * from './registry.js';
export * from './compose.js';
export { roundHalfEven, roundToDigits, hexToRgb, parseWholeNumber, parsePadRatio } from './util.js';
// `trimSpace` (the whitespace rule of `contract`), for the packages that depend on pixels and not on contract (scoring)
export { trimSpace } from '@imageprep/contract';
export { rgbToLab8, lab8ToRgb, rgbToHsv8, hsv8ToRgb } from './lab.js';
