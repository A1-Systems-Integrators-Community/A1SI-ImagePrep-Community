// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import RenameDialog from '../RenameDialog';

function renderDialog(overrides: Partial<React.ComponentProps<typeof RenameDialog>> = {}) {
  const defaultProps = {
    open: true,
    currentName: 'original.png',
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
  const result = render(<RenameDialog {...defaultProps} />);
  return { ...result, props: defaultProps };
}

describe('RenameDialog', () => {
  it('renders with current filename pre-populated', () => {
    renderDialog();
    const input = screen.getByLabelText('Filename');
    expect(input).toHaveValue('original.png');
  });

  it('calls onConfirm with new name when form is submitted', () => {
    const { props } = renderDialog();
    const input = screen.getByLabelText('Filename');
    fireEvent.change(input, { target: { value: 'renamed.png' } });
    fireEvent.click(screen.getByRole('button', { name: /rename/i }));
    expect(props.onConfirm).toHaveBeenCalledWith('renamed.png');
  });

  it('disables Rename button when filename is empty', () => {
    renderDialog();
    const input = screen.getByLabelText('Filename');
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByRole('button', { name: /rename/i })).toBeDisabled();
  });

  it('disables Rename button when filename is only whitespace', () => {
    renderDialog();
    const input = screen.getByLabelText('Filename');
    fireEvent.change(input, { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: /rename/i })).toBeDisabled();
  });

  it('calls onCancel when Cancel is clicked', () => {
    const { props } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(props.onCancel).toHaveBeenCalledOnce();
  });

  it('does not render when closed', () => {
    renderDialog({ open: false });
    expect(screen.queryByLabelText('Filename')).not.toBeInTheDocument();
  });

  it('names an image by default', () => {
    renderDialog();
    expect(screen.getByRole('heading', { name: 'Rename Image' })).toBeInTheDocument();
    expect(screen.getByLabelText('Filename')).toBeInTheDocument();
  });

  it('takes its own title and field label, for a folder', () => {
    renderDialog({ title: 'Rename Folder', fieldLabel: 'Folder name', currentName: 'Trips' });
    expect(screen.getByRole('heading', { name: 'Rename Folder' })).toBeInTheDocument();
    const field = screen.getByLabelText('Folder name');
    expect(field).toHaveValue('Trips');
    fireEvent.change(field, { target: { value: '' } });
    expect(screen.getByText('Folder name cannot be empty')).toBeInTheDocument();
  });
});
