// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import TagCreateDialog from '../TagCreateDialog';

function renderDialog(overrides: Partial<React.ComponentProps<typeof TagCreateDialog>> = {}) {
  const defaultProps = {
    open: true,
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
  const result = render(<TagCreateDialog {...defaultProps} />);
  return { ...result, props: defaultProps };
}

describe('TagCreateDialog', () => {
  it('renders dialog with tag name input and color swatches when open', () => {
    renderDialog();
    expect(screen.getByText('Create Tag')).toBeInTheDocument();
    expect(screen.getByLabelText('Tag Name')).toBeInTheDocument();
    expect(screen.getByText('Select a color')).toBeInTheDocument();
  });

  it('calls onConfirm with name and color on submit', () => {
    const { props } = renderDialog();
    const input = screen.getByLabelText('Tag Name');
    fireEvent.change(input, { target: { value: 'Holiday' } });
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(props.onConfirm).toHaveBeenCalledOnce();
    expect(props.onConfirm).toHaveBeenCalledWith('Holiday', expect.any(String));
  });

  it('disables Create button when name is empty', () => {
    renderDialog();
    const createButton = screen.getByRole('button', { name: /create/i });
    expect(createButton).toBeDisabled();
  });

  it('enables Create button when name is provided', () => {
    renderDialog();
    const input = screen.getByLabelText('Tag Name');
    fireEvent.change(input, { target: { value: 'Profile' } });
    const createButton = screen.getByRole('button', { name: /create/i });
    expect(createButton).toBeEnabled();
  });

  it('calls onCancel when cancel button is clicked', () => {
    const { props } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(props.onCancel).toHaveBeenCalledOnce();
  });

  it('does not render when open is false', () => {
    renderDialog({ open: false });
    expect(screen.queryByText('Create Tag')).not.toBeInTheDocument();
  });

  it('shows a custom color picker input', () => {
    renderDialog();
    const colorInput = screen.getByTitle('Custom color');
    expect(colorInput).toBeInTheDocument();
    expect(colorInput).toHaveAttribute('type', 'color');
  });

  it('trims whitespace from name before calling onConfirm', () => {
    const { props } = renderDialog();
    const input = screen.getByLabelText('Tag Name');
    fireEvent.change(input, { target: { value: '  Trimmed  ' } });
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(props.onConfirm).toHaveBeenCalledWith('Trimmed', expect.any(String));
  });

  // The swatches were clickable boxes with no role or name.
  it('names each colour swatch, marks the chosen one, and saves it', () => {
    const { props } = renderDialog();
    const swatches = within(screen.getByRole('group', { name: 'Select a color' }));
    const grey = swatches.getByRole('button', { name: 'Grey' });
    expect(grey).toHaveAttribute('aria-pressed', 'true');
    const red = swatches.getByRole('button', { name: 'Red' });
    fireEvent.click(red);
    expect(red).toHaveAttribute('aria-pressed', 'true');
    expect(grey).toHaveAttribute('aria-pressed', 'false');
    fireEvent.change(screen.getByLabelText('Tag Name'), { target: { value: 'Urgent' } });
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(props.onConfirm).toHaveBeenCalledWith('Urgent', '#EF4444');
  });

  it('names the custom colour input', () => {
    renderDialog();
    expect(screen.getByLabelText('Custom color')).toHaveAttribute('type', 'color');
  });
});
