// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import PageHeader from '../PageHeader';
import { setPageModule } from '@/modules';

const mockNavigate = vi.fn();

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

describe('PageHeader', () => {
  it('renders the title as an h1', () => {
    render(<PageHeader title="My Page" />);
    const heading = screen.getByRole('heading', { level: 1, name: 'My Page' });
    expect(heading).toBeInTheDocument();
  });

  it('renders the subtitle when provided', () => {
    render(<PageHeader title="t" subtitle="The subtitle" />);
    expect(screen.getByText('The subtitle')).toBeInTheDocument();
  });

  it('renders the back button only when backTo is provided', () => {
    const { rerender } = render(<PageHeader title="t" />);
    expect(screen.queryByLabelText(/back/i)).toBeNull();

    rerender(<PageHeader title="t" backTo={{ label: 'Back to list', path: '/list' }} />);
    expect(screen.getByLabelText('Back to list')).toBeInTheDocument();
  });

  it('navigates to the backTo path when the back button is clicked', () => {
    mockNavigate.mockClear();
    render(<PageHeader title="t" backTo={{ label: 'Back', path: '/list' }} />);
    fireEvent.click(screen.getByLabelText('Back'));
    expect(mockNavigate).toHaveBeenCalledWith('/list');
  });

  it('holds a module’s banner inside the toolbar, so its height counts under it', () => {
    setPageModule({ Banner: () => <p>Something to know</p> });
    render(<PageHeader title="t" />);
    expect(screen.getByRole('banner')).toContainElement(screen.getByText('Something to know'));
    setPageModule({});
  });

  it('renders custom actions on the right', () => {
    render(<PageHeader title="t" actions={<button>Save</button>} />);
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});
