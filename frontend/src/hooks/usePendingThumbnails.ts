// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState } from 'react';
import { getImage } from '@/api/endpoints';
import { thumbnailPending } from '@/utils/thumbnails';
import type { Image } from '@/types';

/** How long the grid waits before asking again about thumbnails still being made. */
export const PENDING_POLL_MS = 5000;
/** At most this many images per round, so a large import doesn't flood the API. */
export const PENDING_POLL_BATCH = 5;

/**
 * The next round's images: up to `PENDING_POLL_BATCH` pending ones, starting after the image the
 * last round asked about last (by its place in `items`) and wrapping around, so every pending image
 * is asked about in turn, and five that never get one can't hold up the rest.
 */
function nextBatch(items: Image[], now: number, lastAsked: string | null): Image[] {
  const pending = items.flatMap((image, index) =>
    thumbnailPending(image, now) ? [{ image, index }] : [],
  );
  const lastIndex = lastAsked === null ? -1 : items.findIndex((image) => image.id === lastAsked);
  const after = pending.findIndex(({ index }) => index > lastIndex);
  const start = after === -1 ? 0 : after;
  return [...pending.slice(start), ...pending.slice(0, start)]
    .slice(0, PENDING_POLL_BATCH)
    .map(({ image }) => image);
}

/**
 * Fills in thumbnails still being made. While `items` has recent images without one (TIFF
 * files whose thumbnails aren't made yet, `thumbnailPending`), it fetches up to five of them every 5 s, in
 * turn, and hands the fresh copies to `apply` (the images store's `applyThumbnails`), until none
 * is pending or ten minutes have passed since the import. A failed request just waits for the next
 * round.
 */
export function usePendingThumbnails(items: Image[], apply: (fresh: Image[]) => void) {
  // A new object every round, so the effect runs again even when nothing else changed.
  const [lastRound, setLastRound] = useState<{ lastAsked: string | null }>({ lastAsked: null });

  useEffect(() => {
    const batch = nextBatch(items, Date.now(), lastRound.lastAsked);
    if (batch.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void Promise.allSettled(batch.map((image) => getImage(image.id))).then((results) => {
        if (cancelled) return;
        apply(
          results.flatMap((result) => (result.status === 'fulfilled' ? [result.value.data] : [])),
        );
        // Ask again even if nothing changed (all still pending, or every request failed).
        setLastRound({ lastAsked: batch[batch.length - 1].id });
      });
    }, PENDING_POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [items, lastRound, apply]);
}
