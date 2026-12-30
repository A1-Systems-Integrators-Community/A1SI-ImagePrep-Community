// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useDraggable } from '@dnd-kit/core';
import { Box } from '@mui/material';
import type { ReactNode } from 'react';

interface DraggableImageProps {
  imageId: string;
  children: ReactNode;
}

export default function DraggableImage({ imageId, children }: DraggableImageProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: imageId,
    data: { type: 'image' },
  });

  const style = transform
    ? {
        transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`,
      }
    : undefined;

  return (
    <Box
      ref={setNodeRef}
      style={style}
      {...listeners}
      {...attributes}
      sx={{ opacity: isDragging ? 0.5 : 1, cursor: 'grab' }}
    >
      {children}
    </Box>
  );
}
