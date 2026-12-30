// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState } from 'react';
import * as api from '@/api/endpoints';
import { apiErrorCode, apiErrorDetail } from '@/utils/apiError';
import type { UpscaleEstimate } from '@/types';

export type EstimateState =
  | { key: string; status: 'loading' }
  | { key: string; status: 'ready'; estimate: UpscaleEstimate }
  | { key: string; status: 'error'; message: string; code: string | undefined };

/** Whether this estimate stops Process All: it is still loading, Lanczos until it is acknowledged, or a size the API refuses. */
export function estimateBlocks(state: EstimateState | null, acknowledged: boolean): boolean {
  if (!state) return false;
  if (state.status === 'error') return state.code === 'output_too_large';
  if (state.status === 'ready') return state.estimate.backend === 'lanczos' && !acknowledged;
  // Still asking: the Lanczos notice may be about to appear, so Process All waits for the answer
  return true;
}

export const ESTIMATE_POLL_MS = 3000;

/**
 * Asks `GET /jobs/estimate/` for this input and scale, and again every few seconds while the API says it is still
 * measuring this machine (`calibrating`). The state belongs to its key: for a different input it reads as loading.
 */
export function useUpscaleEstimate(
  input: { width: number; height: number } | null,
  scale: number | null,
): EstimateState | null {
  const [state, setState] = useState<EstimateState | null>(null);
  const width = input?.width;
  const height = input?.height;
  const key = width && height && scale ? `${width}x${height}x${scale}` : null;

  useEffect(() => {
    if (!width || !height || !scale || !key) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      api
        .getUpscaleEstimate({ width, height, scale })
        .then(({ data }) => {
          if (cancelled) return;
          setState({ key, status: 'ready', estimate: data });
          if (data.calibrating) timer = setTimeout(ask, ESTIMATE_POLL_MS);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setState({
            key,
            status: 'error',
            message: apiErrorDetail(error) ?? 'The time estimate is not available.',
            code: apiErrorCode(error),
          });
        });
    };
    ask();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [width, height, scale, key]);

  if (!key) return null;
  return state?.key === key ? state : { key, status: 'loading' };
}
