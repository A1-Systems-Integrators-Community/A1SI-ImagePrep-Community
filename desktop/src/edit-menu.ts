// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The context menu of text: Electron shows none of its own, so a right click in the search box did nothing. This is the
 * standard one, for a field you can type in (Undo to Select All, each as the OS does it) and for selected text
 * (Copy and Select All). Elsewhere there is none: the app's own menus open on its cards. Nothing here comes from the page but what
 * Electron says about the click.
 */
import type { MenuItemConstructorOptions } from 'electron';

/** The parts of Electron's `context-menu` parameters this reads. */
export interface ClickParams {
  isEditable: boolean;
  selectionText: string;
  editFlags: {
    canUndo: boolean;
    canRedo: boolean;
    canCut: boolean;
    canCopy: boolean;
    canPaste: boolean;
    canSelectAll: boolean;
  };
}

export function editMenu(params: ClickParams): MenuItemConstructorOptions[] | null {
  const flags = params.editFlags;
  if (params.isEditable) {
    return [
      { role: 'undo', enabled: flags.canUndo },
      { role: 'redo', enabled: flags.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: flags.canCut },
      { role: 'copy', enabled: flags.canCopy },
      { role: 'paste', enabled: flags.canPaste },
      { type: 'separator' },
      { role: 'selectAll', enabled: flags.canSelectAll },
    ];
  }
  if (params.selectionText.trim() !== '') {
    return [
      { role: 'copy', enabled: flags.canCopy },
      { role: 'selectAll', enabled: flags.canSelectAll },
    ];
  }
  return null;
}
