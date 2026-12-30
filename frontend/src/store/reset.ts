// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useAuthStore } from './auth';
import { useBatchesStore } from './batches';
import { useFoldersStore } from './folders';
import { useImagesStore } from './images';
import { useNotificationsStore } from './notifications';
import { useProcessingStore } from './processing';
import { pageModule } from '@/modules';

/**
 * Drop what the app holds of the library, for the lock screen: nothing of the account
 * stays in memory (an import goes on, `store/transfers.ts`). Pages fetch again when they mount after
 * unlocking, which also gets freshly signed image links.
 */
export function resetAppData(): void {
  pageModule.reset?.();
  useImagesStore.getState().reset();
  useFoldersStore.getState().reset();
  useBatchesStore.getState().reset();
  useProcessingStore.getState().reset();
  useNotificationsStore.getState().clear();
  useAuthStore.getState().reset();
}

/**
 * After a password change the API's signed image links stop working, so drop the lists that hold
 * them. An import under way carries on: the session that made the change stays.
 */
export function dropSignedLinks(): void {
  useImagesStore.getState().reset();
  useFoldersStore.getState().reset();
  useBatchesStore.getState().reset();
  pageModule.dropSignedLinks?.();
}
