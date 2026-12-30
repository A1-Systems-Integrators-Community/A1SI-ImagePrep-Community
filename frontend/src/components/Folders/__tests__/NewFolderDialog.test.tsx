// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import NewFolderDialog from '../NewFolderDialog';

function renderDialog(overrides: Partial<React.ComponentProps<typeof NewFolderDialog>> = {}) {
  const defaultProps = {
    open: true,
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
  const result = render(<NewFolderDialog {...defaultProps} />);
  return { ...result, props: defaultProps };
}

describe('NewFolderDialog', () => {
  it('renders with empty text field', () => {
    renderDialog();
    expect(screen.getByLabelText('Folder Name')).toHaveValue('');
  });

  it('disables Create button when name is empty', () => {
    renderDialog();
    expect(screen.getByRole('button', { name: /create/i })).toBeDisabled();
  });

  it('enables Create button when name is entered', () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText('Folder Name'), { target: { value: 'Photos' } });
    expect(screen.getByRole('button', { name: /create/i })).toBeEnabled();
  });

  it('calls onConfirm with trimmed name', () => {
    const { props } = renderDialog();
    fireEvent.change(screen.getByLabelText('Folder Name'), { target: { value: '  Photos  ' } });
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(props.onConfirm).toHaveBeenCalledWith('Photos');
  });

  it('calls onCancel when Cancel is clicked', () => {
    const { props } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(props.onCancel).toHaveBeenCalledOnce();
  });
});
