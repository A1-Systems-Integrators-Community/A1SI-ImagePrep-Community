// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ErrorFallback, { ErrorBoundary } from '../ErrorFallback';

describe('ErrorFallback', () => {
  it('renders the default error heading', () => {
    render(<ErrorFallback error={null} />);
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
  });

  it('shows the error message when provided', () => {
    const error = new Error('Network timeout');
    render(<ErrorFallback error={error} />);
    expect(screen.getByText('Network timeout')).toBeInTheDocument();
  });

  it('shows a default message when error has no message', () => {
    render(<ErrorFallback error={null} />);
    expect(screen.getByText('An unexpected error occurred. Please try again.')).toBeInTheDocument();
  });

  it('renders a Try Again button when onReset is provided', () => {
    const onReset = vi.fn();
    render(<ErrorFallback error={null} onReset={onReset} />);
    const button = screen.getByRole('button', { name: /try again/i });
    expect(button).toBeInTheDocument();
  });

  it('calls onReset when Try Again is clicked', () => {
    const onReset = vi.fn();
    render(<ErrorFallback error={null} onReset={onReset} />);
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(onReset).toHaveBeenCalledOnce();
  });

  it('does not render Try Again button when onReset is not provided', () => {
    render(<ErrorFallback error={null} />);
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
  });
});

describe('ErrorBoundary', () => {
  // Suppress console.error from React and the ErrorBoundary during these tests
  const originalError = console.error;
  beforeEach(() => {
    console.error = vi.fn();
  });
  afterEach(() => {
    console.error = originalError;
  });

  function ThrowingChild({ shouldThrow }: { shouldThrow: boolean }) {
    if (shouldThrow) {
      throw new Error('Render error');
    }
    return <div>Child content</div>;
  }

  it('renders children when no error occurs', () => {
    render(
      <ErrorBoundary>
        <ThrowingChild shouldThrow={false} />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Child content')).toBeInTheDocument();
  });

  it('renders error fallback when a child throws', () => {
    render(
      <ErrorBoundary>
        <ThrowingChild shouldThrow={true} />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByText('Render error')).toBeInTheDocument();
  });
});
