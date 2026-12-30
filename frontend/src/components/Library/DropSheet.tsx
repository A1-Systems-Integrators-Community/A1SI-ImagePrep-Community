// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState, type DragEvent as ReactDragEvent } from 'react';
import { Box, Typography } from '@mui/material';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import { pageModule } from '@/modules';
import { useTransfersStore } from '@/store/transfers';
import { getShell } from '@/utils/desktopShell';

/** What it says it takes. */
export const IMAGE_TYPES = 'JPEG, PNG, WebP, AVIF and TIFF (up to 50 MB).';

interface DropSheetProps {
  /** The folder the files go into (null: the library's top). */
  folderId: string | null;
  /** Its name, for the sheet ("Client work"; none: the library's top). */
  destination?: string;
}

/** A drag that carries files from outside the app (not one of the app's own cards). */
const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;

/**
 * Importing by drag: files or folders dragged over the window raise a sheet over it that takes the drop, so the whole
 * page is the drop target and nothing of it sits in the layout. The shell's preload reads the paths from the drop
 * itself; the page only says that one came, and where it goes. Progress and results are the transfers store's.
 */
export default function DropSheet({ folderId, destination }: DropSheetProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const { DropTypes } = pageModule;

  // The sheet is up while files are dragged over the window. Enter and leave fire for every element crossed, so
  // they are counted; a drop anywhere ends it, and the browser never gets to open a file dropped outside the sheet.
  useEffect(() => {
    let depth = 0;
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth += 1;
      setIsDragOver(true);
    };
    const end = () => {
      depth = 0;
      setIsDragOver(false);
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      // Out of the window (no element entered), or the last element left: the sheet goes
      if (depth === 0 || event.relatedTarget === null) end();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') end();
    };
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setIsDragOver(false);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    window.addEventListener('dragend', end);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
      window.removeEventListener('dragend', end);
      window.removeEventListener('keydown', escape);
    };
  }, []);

  const handleDragOver = (event: ReactDragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDrop = (event: ReactDragEvent) => {
    event.preventDefault();
    setIsDragOver(false);
    const importDropped = getShell()?.importDropped;
    if (!importDropped) return;
    void useTransfersStore
      .getState()
      .run('import-images', (context) => importDropped({ ...context, folderId }));
  };

  if (!isDragOver) return null;
  return (
    <Box
      data-testid="drop-sheet"
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      sx={{
        position: 'fixed',
        inset: 0,
        zIndex: (t) => t.zIndex.modal + 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'action.disabledBackground',
        backdropFilter: 'blur(2px)',
        p: 4,
      }}
    >
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 1,
          maxWidth: 520,
          textAlign: 'center',
          px: 5,
          py: 4,
          border: 2,
          borderStyle: 'dashed',
          borderColor: 'primary.main',
          borderRadius: 2,
          bgcolor: 'background.paper',
          pointerEvents: 'none',
        }}
      >
        <FileUploadIcon sx={{ fontSize: 40, color: 'text.secondary' }} />
        <Typography variant="h6" component="p">
          {destination ? `Drop to add to ${destination}` : 'Drop to add to your library'}
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Images and folders of images. {DropTypes ? <DropTypes /> : IMAGE_TYPES}
        </Typography>
      </Box>
    </Box>
  );
}
