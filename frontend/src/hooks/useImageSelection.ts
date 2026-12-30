// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useRef } from 'react';
import { useImagesStore } from '@/store/images';

/**
 * Multi-select hook supporting shift-click range selection,
 * ctrl/cmd-click toggle, and select-all.
 */
export function useImageSelection() {
  const lastSelectedId = useRef<string | null>(null);

  const { selectedIds, selectImage, toggleSelection, selectAll, clearSelection, selectRange } =
    useImagesStore();

  const handleSelect = useCallback(
    (id: string, event: React.MouseEvent) => {
      if (event.shiftKey && lastSelectedId.current) {
        // Shift-click: select range from last selected to current
        selectRange(lastSelectedId.current, id);
      } else if (event.ctrlKey || event.metaKey) {
        // Ctrl/Cmd-click: toggle individual selection
        toggleSelection(id);
      } else {
        // Plain click: select only this item
        clearSelection();
        selectImage(id);
      }
      lastSelectedId.current = id;
    },
    [selectRange, toggleSelection, clearSelection, selectImage],
  );

  const handleCheckboxToggle = useCallback(
    (id: string) => {
      toggleSelection(id);
      lastSelectedId.current = id;
    },
    [toggleSelection],
  );

  return {
    selectedIds,
    handleSelect,
    handleCheckboxToggle,
    selectAll,
    clearSelection,
    isSelected: (id: string) => selectedIds.has(id),
    selectedCount: selectedIds.size,
  };
}
