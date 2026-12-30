// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import type { Image, ThumbnailSize } from '@/types';

const THUMBNAIL_SIZES: ThumbnailSize[] = ['96', '200', '400'];

/**
 * The `srcset` of an image's stored thumbnails (`<url> 96w, <url> 200w, <url> 400w`), with only
 * the sizes made so far; undefined when there are none, so `thumbnail_url` stands alone as the
 * `src` (the original until its thumbnails exist, where a browser can draw it). Pair it with `sizes`, the width
 * the image is shown at, and the browser picks the smallest file that is sharp at that width.
 */
export function thumbnailSrcSet(image: Pick<Image, 'thumbnails'>): string | undefined {
  const candidates = THUMBNAIL_SIZES.flatMap((size) => {
    const url = image.thumbnails[size];
    return url ? [`${url} ${size}w`] : [];
  });
  return candidates.length > 0 ? candidates.join(', ') : undefined;
}

/** A new picture waits this long at most for its first thumbnail before the grid stops asking. */
export const PENDING_THUMBNAIL_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * Whether an image's thumbnail is still to come. `thumbnail_url` is null only for a TIFF
 * image a worker hasn't made a thumbnail of yet (any other image falls back to its
 * original): a recent one is worth asking about again; an older one has failed, and asking again won't
 * help.
 */
export function thumbnailPending(
  image: Pick<Image, 'thumbnail_url' | 'created_at'>,
  now: number,
): boolean {
  if (image.thumbnail_url) return false;
  // A negative age (the server's clock ahead of this one) still counts as recent.
  return now - Date.parse(image.created_at) < PENDING_THUMBNAIL_MAX_AGE_MS;
}
