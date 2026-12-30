// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback } from 'react';
import {
  DndContext,
  DragEndEvent,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { ReactNode } from 'react';
import { useImagesStore } from '@/store/images';

interface DragDropProviderProps {
  children: ReactNode;
  onMoveImages: (imageIds: string[], targetFolderId: string) => Promise<void>;
}

export default function DragDropProvider({ children, onMoveImages }: DragDropProviderProps) {
  // Require a minimum distance before starting drag to avoid accidental drags
  const mouseSensor = useSensor(MouseSensor, {
    activationConstraint: { distance: 8 },
  });
  const touchSensor = useSensor(TouchSensor, {
    activationConstraint: { delay: 200, tolerance: 6 },
  });
  const sensors = useSensors(mouseSensor, touchSensor);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over) return;

      // Only move if dropped on a folder
      if (over.data.current?.type !== 'folder') return;

      const draggedId = active.id as string;
      const folderId = over.id as string;

      // If the dragged image is part of a multi-selection, move all selected
      const { selectedIds } = useImagesStore.getState();
      const imageIds = selectedIds.has(draggedId) ? Array.from(selectedIds) : [draggedId];

      onMoveImages(imageIds, folderId);
    },
    [onMoveImages],
  );

  return (
    <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
      {children}
    </DndContext>
  );
}
