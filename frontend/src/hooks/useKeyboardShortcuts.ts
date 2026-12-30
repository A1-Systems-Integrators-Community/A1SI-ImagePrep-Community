// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useCallback } from 'react';

/**
 * Keyboard shortcut definitions.
 *
 * Each shortcut maps a key combination to a named action.
 * Modifiers (ctrl, meta) are optional.
 */
interface ShortcutDef {
  key: string;
  ctrl?: boolean;
  meta?: boolean;
}

interface ShortcutAction {
  shortcut: ShortcutDef;
  action: () => void;
  /** If true, shortcut is disabled when an input/textarea is focused */
  ignoreInInput?: boolean;
}

function matchesShortcut(event: KeyboardEvent, shortcut: ShortcutDef): boolean {
  if (event.key.toLowerCase() !== shortcut.key.toLowerCase()) return false;
  if (shortcut.ctrl && !event.ctrlKey) return false;
  if (shortcut.meta && !event.metaKey) return false;
  // Ensure we don't match when extra modifiers are pressed
  if (!shortcut.ctrl && event.ctrlKey && !event.metaKey) return false;
  if (!shortcut.meta && event.metaKey && !event.ctrlKey) return false;
  return true;
}

function isInputFocused(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input') {
    // A focused checkbox or radio takes no typing, so shortcuts still apply: Delete works right
    // after checking images in the list view.
    const type = (el as HTMLInputElement).type;
    return type !== 'checkbox' && type !== 'radio';
  }
  return tag === 'textarea' || tag === 'select' || (el as HTMLElement).isContentEditable;
}

/**
 * Register global keyboard shortcuts.
 *
 * Shortcuts are automatically cleaned up when the component unmounts
 * or when the actions array changes.
 *
 * @example
 * ```ts
 * useKeyboardShortcuts([
 *   { shortcut: { key: 'Escape' }, action: clearSelection },
 *   { shortcut: { key: 'a', ctrl: true }, action: selectAll },
 * ]);
 * ```
 */
export function useKeyboardShortcuts(actions: ShortcutAction[]) {
  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      for (const { shortcut, action, ignoreInInput = true } of actions) {
        if (ignoreInInput && isInputFocused()) continue;
        if (matchesShortcut(event, shortcut)) {
          event.preventDefault();
          action();
          return;
        }
      }
    },
    [actions],
  );

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);
}
