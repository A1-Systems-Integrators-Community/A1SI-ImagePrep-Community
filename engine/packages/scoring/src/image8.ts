// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// An 8-bit RGB or RGBA image, interleaved, which a step may change in place (a step owns its input: the caller keeps no
// other reference). A `Raster` from `pixels` with `depth` 8 and 3 or 4 channels is assignable to it. Anything else is
// refused with a clear message: the steps only take 8-bit RGB or RGBA.

export interface Image8 {
  width: number;
  height: number;
  channels: 3 | 4;
  depth?: 8 | 16 | 32;
  data: Uint8Array;
}

export function assertImage8(img: Image8): void {
  if (img.depth !== undefined && img.depth !== 8)
    throw new RangeError(`The step works on 8-bit images, not ${img.depth}-bit.`);
  if (img.channels !== 3 && img.channels !== 4)
    throw new RangeError('The step works on RGB or RGBA images.');
  if (img.data.length !== img.width * img.height * img.channels)
    throw new RangeError('The image data does not match its size.');
}
