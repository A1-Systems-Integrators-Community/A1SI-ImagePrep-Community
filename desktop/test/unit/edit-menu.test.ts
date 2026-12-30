// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { editMenu, type ClickParams } from '../../src/edit-menu';

const flags = {
  canUndo: true,
  canRedo: false,
  canCut: true,
  canCopy: true,
  canPaste: true,
  canSelectAll: true,
};
const click = (over: Partial<ClickParams>): ClickParams => ({
  isEditable: false,
  selectionText: '',
  editFlags: flags,
  ...over,
});

describe('editMenu', () => {
  it('is the standard one in a field you can type in, each item enabled as the field allows', () => {
    const items = editMenu(click({ isEditable: true }))!;
    expect(items.filter((i) => i.role).map((i) => i.role)).toEqual([
      'undo',
      'redo',
      'cut',
      'copy',
      'paste',
      'selectAll',
    ]);
    expect(items.find((i) => i.role === 'redo')?.enabled).toBe(false);
    expect(items.find((i) => i.role === 'undo')?.enabled).toBe(true);
  });

  it('is Copy and Select All over selected text', () => {
    const items = editMenu(click({ selectionText: 'a file name' }))!;
    expect(items.map((i) => i.role)).toEqual(['copy', 'selectAll']);
  });

  it('is nothing elsewhere: the app’s own menus open on its cards', () => {
    expect(editMenu(click({}))).toBeNull();
    expect(editMenu(click({ selectionText: '   ' }))).toBeNull();
  });

  it('carries no label of the page’s: only roles the OS words itself', () => {
    const items = editMenu(click({ isEditable: true, selectionText: '<img onerror=x>' }))!;
    for (const item of items) expect(item.label).toBeUndefined();
  });
});
