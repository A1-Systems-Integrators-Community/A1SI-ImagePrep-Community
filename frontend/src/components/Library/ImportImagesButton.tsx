// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Button } from '@mui/material';
import DriveFolderUploadIcon from '@mui/icons-material/DriveFolderUpload';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import { useTransfersStore } from '@/store/transfers';
import { getShell } from '@/utils/desktopShell';

interface Props {
  /** The folder the images go into (null: the library's top). */
  folderId: string | null;
}

/**
 * "Import images…" and "Import folder…": the desktop app's file dialogs (opened by the shell, which sends the paths to the API itself).
 * Not rendered in a plain browser. Disabled while an import or export runs.
 */
export default function ImportImagesButton({ folderId }: Props) {
  const shell = getShell();
  const busy = useTransfersStore((s) => s.pending !== null || s.progress !== null);
  const run = useTransfersStore((s) => s.run);
  if (!shell) return null;

  return (
    <>
      <Button
        variant="outlined"
        size="small"
        startIcon={<FileUploadIcon />}
        disabled={busy}
        onClick={() =>
          void run('import-images', (context) => shell.importImages({ ...context, folderId }))
        }
      >
        Import images…
      </Button>
      <Button
        variant="outlined"
        size="small"
        startIcon={<DriveFolderUploadIcon />}
        disabled={busy}
        onClick={() =>
          void run('import-folder', (context) => shell.importFolder({ ...context, folderId }))
        }
      >
        Import folder…
      </Button>
    </>
  );
}
