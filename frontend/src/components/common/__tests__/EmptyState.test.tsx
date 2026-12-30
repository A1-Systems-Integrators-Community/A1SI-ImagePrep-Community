// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import EmptyState from '../EmptyState';

describe('EmptyState', () => {
  it('renders the title', () => {
    render(<EmptyState title="Nothing here" />);
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
  });

  it('renders the description when provided', () => {
    render(<EmptyState title="t" description="Long description text" />);
    expect(screen.getByText('Long description text')).toBeInTheDocument();
  });

  it('does NOT render description when omitted', () => {
    render(<EmptyState title="t" />);
    expect(screen.queryByText(/long description/i)).toBeNull();
  });

  it('renders the action button only when both actionLabel and onAction are provided', () => {
    const onAction = vi.fn();
    render(<EmptyState title="t" actionLabel="Click me" onAction={onAction} />);
    const btn = screen.getByRole('button', { name: 'Click me' });
    fireEvent.click(btn);
    expect(onAction).toHaveBeenCalledOnce();
  });

  it('does NOT render the action button when only actionLabel is provided', () => {
    render(<EmptyState title="t" actionLabel="Click me" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders a custom icon when provided', () => {
    render(<EmptyState title="t" icon={<span data-testid="custom-icon">!</span>} />);
    expect(screen.getByTestId('custom-icon')).toBeInTheDocument();
  });
});
