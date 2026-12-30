// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect } from 'react';
import { useShellCommands } from '@/hooks/useShellCommands';
import { useFoldersStore } from '@/store/folders';
import { transferStillRunning, useTransfersStore } from '@/store/transfers';
import { getShell, type ImageprepShell } from '@/utils/desktopShell';
import TransferResultDialog from './TransferResultDialog';
import { useTransfer } from './useTransfer';

/**
 * The File menu's library commands: import pictures or a folder of them, export the whole library to a `.imageprep`
 * file, import one, and restore a database backup (the app restarts afterwards). The file dialogs
 * belong to the shell's main process. The imports and exports run in `useTransfersStore` (their progress is
 * `TransferPanel`'s); this shows what came of them, and of a restore.
 */
export default function LibraryCommands() {
  const { state, run, close } = useTransfer();
  const outcome = useTransfersStore((s) => s.outcome);
  const dismiss = useTransfersStore((s) => s.dismiss);

  /** Images or a whole folder, into the folder that is open. */
  const importInto = (
    operation: 'import-images' | 'import-folder',
    call: ImageprepShell['importImages'],
  ) => {
    const folderId = useFoldersStore.getState().currentFolderId;
    void useTransfersStore.getState().run(operation, (context) => call({ ...context, folderId }));
  };

  useShellCommands((command) => {
    const shell = getShell();
    if (!shell) return;
    const { run: transfer } = useTransfersStore.getState();
    switch (command) {
      case 'import-images':
        importInto(command, shell.importImages);
        break;
      case 'import-folder':
        importInto(command, shell.importFolder);
        break;
      case 'export-library':
        void transfer(command, (context) => shell.exportLibrary(context));
        break;
      case 'import-library':
        void transfer(command, (context) => shell.importLibrary(context));
        break;
      case 'open-library':
        void useTransfersStore.getState().openWaiting();
        break;
      case 'restore-backup':
        // The shell would answer busy, and that answer would outlast the running operation's own
        if (!transferStillRunning()) {
          void run('Restore a backup', (context) => shell.restoreBackup(context));
        }
        break;
      default:
        break;
    }
  });

  // Behind the lock no command arrives: what was opened meanwhile is asked for once this is on screen
  useEffect(() => void useTransfersStore.getState().openWaiting(), []);

  return outcome ? (
    <TransferResultDialog state={{ phase: 'result', ...outcome }} onClose={dismiss} />
  ) : (
    <TransferResultDialog state={state} onClose={close} />
  );
}
