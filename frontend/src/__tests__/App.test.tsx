// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Outlet } from 'react-router-dom';
import { setPageModule } from '@/modules';
import App from '../App';

// Stands in for the session gate: whatever renders behind it needs the local account.
let open = false;
vi.mock('@/components/SessionGate', () => ({
  default: () => (open ? <Outlet /> : <div>Session required</div>),
}));
vi.mock('@/components/Layout', () => ({ default: () => <Outlet /> }));
vi.mock('@/pages/Images', () => ({ default: () => <div>Images page</div> }));

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe('App routes', () => {
  it('puts any other path behind the session gate', async () => {
    renderAt('/no-such-page');
    expect(await screen.findByText('Session required')).toBeInTheDocument();
  });

  it('serves a module’s own pages behind the gate, and sends an unknown path to the library', async () => {
    open = true;
    renderAt('/sketches');
    expect(await screen.findByText('Images page')).toBeInTheDocument();
    cleanup();

    setPageModule({ routes: [{ path: '/sketches', element: <div>Sketches page</div> }] });
    renderAt('/sketches');
    expect(await screen.findByText('Sketches page')).toBeInTheDocument();
    cleanup();
    open = false;
    renderAt('/sketches');
    expect(await screen.findByText('Session required')).toBeInTheDocument();
    setPageModule({});
  });
});
