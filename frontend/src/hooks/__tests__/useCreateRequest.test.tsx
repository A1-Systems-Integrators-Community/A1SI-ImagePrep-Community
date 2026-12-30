// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useCreateRequest } from '../useCreateRequest';

function Page({ kind }: { kind: 'batch' | 'folder' }) {
  const [asked, answered] = useCreateRequest(kind);
  const { state } = useLocation();
  return (
    <>
      <p>{asked ? 'asked' : 'not asked'}</p>
      <p>state: {JSON.stringify(state)}</p>
      <button type="button" onClick={answered}>
        answer
      </button>
    </>
  );
}

const renderAt = (kind: 'batch' | 'folder', state: unknown) =>
  render(
    <MemoryRouter initialEntries={[{ pathname: '/batches', state }]}>
      <Page kind={kind} />
    </MemoryRouter>,
  );

describe('useCreateRequest', () => {
  it('is asked by the location state of its kind, and answering clears it', () => {
    renderAt('batch', { create: 'batch' });
    expect(screen.getByText('asked')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'answer' }));
    expect(screen.getByText('not asked')).toBeInTheDocument();
    expect(screen.getByText('state: null')).toBeInTheDocument();
  });

  it('ignores another kind, and leaves its state alone', () => {
    renderAt('folder', { create: 'batch' });
    expect(screen.getByText('not asked')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'answer' }));
    expect(screen.getByText('state: {"create":"batch"}')).toBeInTheDocument();
  });
});
