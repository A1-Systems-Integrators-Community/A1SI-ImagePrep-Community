// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useMemo, useState } from 'react';
import { listBatchImages } from '@/api/endpoints';
import { extractCursor } from '@/utils/pagination';

/** A stop for a list that never ends: 5,000 pictures (a batch itself has no cap). */
const MAX_PAGES = 100;

/**
 * Every image id of a batch, for the picker's "Already in batch": the page itself holds only what
 * has scrolled into it. Read a page at a time while `wanted`, so the set grows as pages arrive,
 * and read again the next time (the batch may have changed).
 */
export function useBatchMemberIds(batchId: string | undefined, wanted: boolean): Set<string> {
  const [loaded, setLoaded] = useState<{ batchId: string; ids: string[] } | null>(null);
  if (!wanted && loaded !== null) setLoaded(null);

  useEffect(() => {
    if (!batchId || !wanted) return;
    let cancelled = false;
    const read = async () => {
      const ids: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const { data } = await listBatchImages(batchId, cursor ? { cursor } : undefined);
        if (cancelled) return;
        ids.push(...data.results.map((member) => member.image.id));
        setLoaded({ batchId, ids: [...ids] });
        cursor = extractCursor(data.next);
        if (!cursor) return;
      }
    };
    // A failed page leaves the rest unmarked; adding a picture that is already there adds nothing.
    read().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [batchId, wanted]);

  return useMemo(
    () => new Set(loaded && loaded.batchId === batchId ? loaded.ids : []),
    [loaded, batchId],
  );
}
