// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useDroppable } from '@dnd-kit/core';
import { Box } from '@mui/material';
import type { ReactNode } from 'react';

interface DroppableFolderProps {
  folderId: string;
  children: ReactNode;
}

export default function DroppableFolder({ folderId, children }: DroppableFolderProps) {
  const { isOver, setNodeRef } = useDroppable({
    id: folderId,
    data: { type: 'folder' },
  });

  return (
    <Box
      ref={setNodeRef}
      sx={{
        outline: isOver ? 2 : 0,
        outlineColor: 'primary.main',
        outlineOffset: 2,
        borderRadius: 1,
        transition: 'outline 0.15s ease',
      }}
    >
      {children}
    </Box>
  );
}
