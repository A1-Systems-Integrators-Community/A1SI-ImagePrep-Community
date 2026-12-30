// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { isAxiosError } from 'axios';
import { ShellDownloadError } from '@/utils/downloadError';
import { pageModule } from '@/modules';

function detailOf(data: unknown): string | undefined {
  if (data && typeof data === 'object') {
    if ('detail' in data && typeof data.detail === 'string') return data.detail;
  }
  return undefined;
}

/** The API's own words for a failed request (`detail`, which every API error has), if any. */
export function apiErrorDetail(err: unknown): string | undefined {
  if (!isAxiosError(err)) return undefined;
  return detailOf(err.response?.data);
}

/** The `code` the API's error body names, if any: what callers branch on, never the `detail` text. */
export function apiErrorCode(err: unknown): string | undefined {
  if (!isAxiosError(err)) return undefined;
  const data: unknown = err.response?.data;
  if (data && typeof data === 'object' && 'code' in data && typeof data.code === 'string') {
    return data.code;
  }
  return undefined;
}

/** Why the engine refused what was asked, when the refusal is a module's to explain; null for any other failure. */
export function refusalDetail(err: unknown): string | null {
  return pageModule.refusal?.(err) ?? null;
}

/** `apiErrorDetail`, or the words of a download the shell refused. */
export function downloadErrorDetail(err: unknown): string | undefined {
  return err instanceof ShellDownloadError ? err.message : apiErrorDetail(err);
}
