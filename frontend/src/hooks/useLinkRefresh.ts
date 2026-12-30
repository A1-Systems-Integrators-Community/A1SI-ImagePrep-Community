// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useRef } from 'react';
import { linksMayHaveExpired } from '@/utils/imageLinks';

/**
 * Fetches image links again once they may have expired, for a component that loads its own (the image page).
 *
 * Call `markFetched()` when the response that carries the links arrives, and pass `onLinkError` to the `onError`
 * of every image that shows one. The first failure after the links' lifetime (`utils/imageLinks.ts`) runs
 * `refetch`. Failures while it runs, and failures of younger links (an image broken for another reason), do
 * nothing, so a stale page makes one request and a broken image never loops. After a failed `refetch`, the next
 * failing image tries again.
 */
export function useLinkRefresh(refetch: () => Promise<void>) {
  const fetchedAt = useRef<number | null>(null);
  const refreshing = useRef(false);

  const markFetched = useCallback(() => {
    fetchedAt.current = Date.now();
  }, []);

  const onLinkError = useCallback(async () => {
    const startedAt = Date.now();
    if (refreshing.current || !linksMayHaveExpired(fetchedAt.current, startedAt)) return;
    refreshing.current = true;
    try {
      await refetch();
      fetchedAt.current = startedAt;
    } catch {
      // The links keep their old time, so the next image that fails tries again.
    } finally {
      refreshing.current = false;
    }
  }, [refetch]);

  return { markFetched, onLinkError };
}
