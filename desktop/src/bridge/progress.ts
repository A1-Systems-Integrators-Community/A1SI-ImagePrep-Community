// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * How far an import or export has got, as main tells the page: which of the four, files done and the total.
 * Never a path, a file name or a server's words. `preload.ts` repeats the channel and the operations.
 */
export const PROGRESS_CHANNEL = 'imageprep:transfer-progress';

export const TRANSFER_OPERATIONS = [
  'import-images',
  'import-folder',
  'export-library',
  'import-library',
] as const;

export type TransferOperation = (typeof TRANSFER_OPERATIONS)[number];

export interface TransferProgress {
  operation: TransferOperation;
  /** Files finished; while `total` is null, the pictures found so far. */
  done: number;
  total: number | null;
}
