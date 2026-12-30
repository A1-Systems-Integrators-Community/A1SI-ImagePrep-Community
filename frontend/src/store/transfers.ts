// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { create } from 'zustand';
import { useBatchesStore } from '@/store/batches';
import { useFoldersStore } from '@/store/folders';
import { useImagesStore } from '@/store/images';
import { useNotificationsStore } from '@/store/notifications';
import { useSessionStore } from '@/store/session';
import {
  getShell,
  shellContext,
  type ShellContext,
  type ShellResult,
  type TransferOperation,
  type TransferProgress,
} from '@/utils/desktopShell';

const TITLES: Record<TransferOperation, string> = {
  'import-images': 'Import images',
  'import-folder': 'Import folder',
  'export-library': 'Export library',
  'import-library': 'Import library',
};

/** What came of an operation, until the person closes it. */
export interface TransferOutcome {
  title: string;
  result: ShellResult;
}

interface TransfersState {
  /** The call this page made and waits for: its native dialog is open, or the work runs. */
  pending: TransferOperation | null;
  /** What the shell says is running; null until its dialog has closed. */
  progress: TransferProgress | null;
  /** Cancel was pressed, and the work has not ended yet. */
  cancelling: boolean;
  outcome: TransferOutcome | null;

  run: (
    operation: TransferOperation,
    call: (context: ShellContext) => Promise<ShellResult>,
  ) => Promise<void>;
  /** A library file opened from the system, if one waits: the shell asks about it, and mostly there is nothing to say. */
  openWaiting: () => Promise<void>;
  /** Takes over what an earlier page of this window was waiting for, if there is anything. */
  resume: () => Promise<void>;
  setProgress: (progress: TransferProgress | null) => void;
  cancel: () => void;
  dismiss: () => void;
}

/**
 * Loads again what an import added to. Not behind the lock screen, which dropped the lists: the pages fetch them when
 * they mount. A batch's pictures, if those are on screen, are not the list an import goes into.
 */
function reload(operation: TransferOperation): void {
  if (useSessionStore.getState().phase === 'locked') return;
  const images = useImagesStore.getState();
  // `activeBatchId` is set as soon as a batch is asked for, before its pictures arrive: a refetch would drop it
  if (images.activeBatchId === null) void images.refetchImages();
  const folders = useFoldersStore.getState();
  void folders.fetchFolders(folders.currentFolderId);
  if (operation === 'import-library') {
    const batches = useBatchesStore.getState();
    void batches.fetchBatches(batches.listParams);
  }
}

/** Whether the library may hold more than before; an error can follow a partial import of any kind. */
function added(operation: TransferOperation, result: ShellResult): boolean {
  if (result.kind === 'error') return operation !== 'export-library';
  if (operation === 'import-library') return result.kind === 'library-imported';
  return result.kind === 'imported' && result.imported + result.duplicates > 0;
}

/** Says so, and answers true, while an import or export runs: nothing else of the kind can start then. */
export function transferStillRunning(): boolean {
  const { pending, progress } = useTransfersStore.getState();
  if (!pending && !progress) return false;
  useNotificationsStore.getState().addToast({
    message: 'An import or export is still running. Wait for it to finish, or cancel it.',
    severity: 'info',
  });
  return true;
}

/**
 * The imports and exports of the desktop app, kept outside the pages so that one carries on, and can be seen and
 * cancelled, wherever the person goes, the lock screen included. It holds counts and, in an outcome, what the result
 * dialog shows; that dialog is only drawn while the app is unlocked.
 */
export const useTransfersStore = create<TransfersState>((set) => ({
  pending: null,
  progress: null,
  cancelling: false,
  outcome: null,

  run: async (operation, call) => {
    if (transferStillRunning()) return;
    const title = TITLES[operation];
    const context = shellContext();
    if (!context) {
      set({ outcome: { title, result: { kind: 'error', code: 'refused' } } });
      return;
    }
    set({ pending: operation, cancelling: false, outcome: null });
    let result: ShellResult;
    try {
      result = await call(context);
    } catch {
      result = { kind: 'error', code: 'refused' };
    }
    set({
      pending: null,
      progress: null,
      cancelling: false,
      // A closed native dialog needs no answer
      outcome: result.kind === 'cancelled' ? null : { title, result },
    });
    if (added(operation, result)) reload(operation);
  },

  openWaiting: async () => {
    const call = getShell()?.importOpened;
    const context = shellContext();
    if (!call || !context) return;
    const result = await call(context).catch((): ShellResult => ({ kind: 'cancelled' }));
    if (result.kind === 'cancelled') return;
    set({
      progress: null,
      cancelling: false,
      outcome: { title: TITLES['import-library'], result },
    });
    if (added('import-library', result)) reload('import-library');
  },

  resume: async () => {
    const held = await getShell()
      ?.resumeTransfer?.()
      .catch(() => null);
    if (!held) return;
    const { operation, result } = held;
    set({ progress: null, cancelling: false, outcome: { title: TITLES[operation], result } });
    if (added(operation, result)) reload(operation);
  },

  setProgress: (progress) =>
    set(({ pending, progress: before }) => {
      if (!progress) return { progress: null, cancelling: false };
      // One this page didn't start (a library opened from the system): what an earlier one came to is over
      return pending || before ? { progress } : { progress, outcome: null };
    }),

  cancel: () => {
    set({ cancelling: true });
    void getShell()?.cancelTransfer?.();
  },

  dismiss: () => set({ outcome: null }),
}));
