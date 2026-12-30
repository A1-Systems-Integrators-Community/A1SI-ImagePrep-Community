// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useBatchMemberIds } from '../useBatchMemberIds';
import * as api from '@/api/endpoints';
import { settle } from '@/__tests__/settle';

vi.mock('@/api/endpoints', () => ({ listBatchImages: vi.fn() }));

const page = (ids: string[], next: string | null) =>
  ({ data: { results: ids.map((id) => ({ image: { id } })), next, previous: null } }) as never;

describe('useBatchMemberIds', () => {
  beforeEach(() => {
    vi.mocked(api.listBatchImages).mockReset();
  });

  it('reads every page of the batch, following next by its cursor', async () => {
    vi.mocked(api.listBatchImages)
      .mockResolvedValueOnce(page(['a'], '/api/v1/batches/b/images/?cursor=c2'))
      .mockResolvedValueOnce(page(['b'], null));
    const { result } = renderHook(() => useBatchMemberIds('b', true));
    await waitFor(() => expect([...result.current]).toEqual(['a', 'b']));
    expect(api.listBatchImages).toHaveBeenLastCalledWith('b', { cursor: 'c2' });
  });

  it('asks for nothing until wanted, and forgets when no longer wanted', async () => {
    vi.mocked(api.listBatchImages).mockResolvedValue(page(['a'], null));
    const { result, rerender } = renderHook(({ wanted }) => useBatchMemberIds('b', wanted), {
      initialProps: { wanted: false },
    });
    await settle();
    expect(api.listBatchImages).not.toHaveBeenCalled();
    rerender({ wanted: true });
    await waitFor(() => expect(result.current.size).toBe(1));
    rerender({ wanted: false });
    expect(result.current.size).toBe(0);
  });

  it('keeps the pages it has when a later one fails', async () => {
    vi.mocked(api.listBatchImages)
      .mockResolvedValueOnce(page(['a'], '/api/v1/batches/b/images/?cursor=c2'))
      .mockRejectedValueOnce(new Error('429'));
    const { result } = renderHook(() => useBatchMemberIds('b', true));
    await waitFor(() => expect(api.listBatchImages).toHaveBeenCalledTimes(2));
    await settle();
    expect([...result.current]).toEqual(['a']);
  });
});
