// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useLinkRefresh } from '../useLinkRefresh';
import { LINK_LIFETIME_MS } from '@/utils/imageLinks';

const T0 = 1_000_000;

describe('useLinkRefresh', () => {
  let now: MockInstance<() => number>;

  beforeEach(() => {
    now = vi.spyOn(Date, 'now').mockReturnValue(T0);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup(refetch: () => Promise<void> = vi.fn().mockResolvedValue(undefined)) {
    const { result } = renderHook(() => useLinkRefresh(refetch));
    return { result, refetch };
  }

  it('does nothing before any links arrived', async () => {
    const { result, refetch } = setup();
    now.mockReturnValue(T0 + LINK_LIFETIME_MS * 2);
    await act(() => result.current.onLinkError());
    expect(refetch).not.toHaveBeenCalled();
  });

  it('does nothing while the links are younger than their lifetime', async () => {
    const { result, refetch } = setup();
    act(() => result.current.markFetched());
    now.mockReturnValue(T0 + LINK_LIFETIME_MS - 1);
    await act(() => result.current.onLinkError());
    expect(refetch).not.toHaveBeenCalled();
  });

  it('refetches once the links may have expired, then waits for the new ones to age', async () => {
    const { result, refetch } = setup();
    act(() => result.current.markFetched());
    now.mockReturnValue(T0 + LINK_LIFETIME_MS);
    await act(() => result.current.onLinkError());
    expect(refetch).toHaveBeenCalledTimes(1);

    // An image that still fails is broken for another reason.
    now.mockReturnValue(T0 + LINK_LIFETIME_MS + 1000);
    await act(() => result.current.onLinkError());
    expect(refetch).toHaveBeenCalledTimes(1);

    now.mockReturnValue(T0 + LINK_LIFETIME_MS * 2);
    await act(() => result.current.onLinkError());
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it('makes one request however many images fail at once', async () => {
    let finish!: () => void;
    const refetch = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = () => resolve();
        }),
    );
    const { result } = setup(refetch);
    act(() => result.current.markFetched());
    now.mockReturnValue(T0 + LINK_LIFETIME_MS);

    await act(async () => {
      const first = result.current.onLinkError();
      void result.current.onLinkError();
      void result.current.onLinkError();
      finish();
      await first;
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('lets the next failing image try again after a failed refetch', async () => {
    const refetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    const { result } = setup(refetch);
    act(() => result.current.markFetched());
    now.mockReturnValue(T0 + LINK_LIFETIME_MS);

    await act(() => result.current.onLinkError());
    await act(() => result.current.onLinkError());
    expect(refetch).toHaveBeenCalledTimes(2);
  });
});
