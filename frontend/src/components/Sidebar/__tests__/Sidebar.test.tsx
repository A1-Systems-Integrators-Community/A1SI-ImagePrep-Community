// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { Batch, Folder } from '@/types';
import { useAuthStore } from '@/store/auth';
import { useBatchesStore } from '@/store/batches';
import { useFoldersStore } from '@/store/folders';
import { useImagesStore } from '@/store/images';

const listFolders = vi.fn();
const listBatches = vi.fn();
vi.mock('@/api/endpoints', () => ({
  listFolders: (params: unknown) => listFolders(params),
  listBatches: () => listBatches(),
  getFolder: vi.fn(),
}));

import SidebarFolders from '../SidebarFolders';
import SidebarBatches, { SIDEBAR_BATCHES } from '../SidebarBatches';

const folder = (id: string, name: string, subfolders = 0): Folder => ({
  id,
  name,
  parent: null,
  image_count: 0,
  subfolder_count: subfolders,
  created_at: '',
  updated_at: '',
});
const batch = (id: string, name: string) => ({ id, name }) as Batch;

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}|${JSON.stringify(location.state)}`}</p>;
}

function renderAt(path: string, ui: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      {ui}
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useAuthStore.setState({ orgId: '1' });
});
afterEach(() => {
  useFoldersStore.getState().reset();
  useImagesStore.getState().reset();
  useBatchesStore.getState().reset();
  vi.clearAllMocks();
});

describe('SidebarFolders', () => {
  beforeEach(() => {
    listFolders.mockImplementation(({ parent }: { parent: string }) =>
      Promise.resolve({
        data:
          parent === 'root'
            ? [folder('f1', 'Client work', 1), folder('f2', 'Personal')]
            : [folder('f3', 'Spring')],
      }),
    );
  });

  it('lists the top folders and opens one on a click, on the images page', async () => {
    const navigateToFolder = vi.fn();
    useFoldersStore.setState({ navigateToFolder });
    renderAt('/batches', <SidebarFolders />);
    fireEvent.click(await screen.findByRole('button', { name: 'Personal' }));
    expect(navigateToFolder).toHaveBeenCalledWith('f2');
    expect(screen.getByTestId('where')).toHaveTextContent('/images|');
  });

  it('opens a level on its arrow, without opening the folder', async () => {
    const navigateToFolder = vi.fn();
    useFoldersStore.setState({ navigateToFolder });
    renderAt('/images', <SidebarFolders />);
    await screen.findByRole('button', { name: 'Client work' });
    expect(screen.queryByRole('button', { name: 'Expand Personal' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand Client work' }));
    expect(await screen.findByRole('button', { name: 'Spring' })).toBeInTheDocument();
    expect(navigateToFolder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Client work' }));
    expect(screen.queryByRole('button', { name: 'Spring' })).toBeNull();
  });

  it('marks the open folder, but only on the images page', async () => {
    useFoldersStore.setState({ currentFolderId: 'f2' });
    const { unmount } = renderAt('/images', <SidebarFolders />);
    expect(await screen.findByRole('button', { name: 'Personal' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    unmount();
    renderAt('/deleted', <SidebarFolders />);
    expect(await screen.findByRole('button', { name: 'Personal' })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('asks again when the page changes its folders', async () => {
    renderAt('/images', <SidebarFolders />);
    await screen.findByRole('button', { name: 'Personal' });
    const calls = listFolders.mock.calls.length;
    useFoldersStore.setState({ items: [folder('f9', 'New')] });
    await vi.waitFor(() => expect(listFolders.mock.calls.length).toBeGreaterThan(calls));
  });

  it('makes a new folder through the page', async () => {
    renderAt('/deleted', <SidebarFolders />);
    fireEvent.click(screen.getByRole('button', { name: 'Add a folder' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/images|{"create":"folder"}');
    await screen.findByRole('button', { name: 'Personal' });
  });

  it('shows nothing, and does not fail, when the folders cannot be read', async () => {
    listFolders.mockRejectedValue(new Error('down'));
    renderAt('/images', <SidebarFolders />);
    await vi.waitFor(() => expect(listFolders).toHaveBeenCalled());
    expect(
      within(screen.getByRole('region', { name: 'Folders' })).queryAllByRole('button'),
    ).toHaveLength(1);
  });
});

describe('SidebarBatches', () => {
  it('lists the newest batches and opens one', async () => {
    listBatches.mockResolvedValue({
      data: {
        results: Array.from({ length: SIDEBAR_BATCHES + 3 }, (_, i) =>
          batch(`b${i}`, `Batch ${i}`),
        ),
      },
    });
    renderAt('/images', <SidebarBatches />);
    fireEvent.click(await screen.findByRole('button', { name: 'Batch 1' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/batches/b1|');
    expect(screen.queryByRole('button', { name: `Batch ${SIDEBAR_BATCHES}` })).toBeNull();
  });

  it('marks the batch whose page is open', async () => {
    listBatches.mockResolvedValue({ data: { results: [batch('b1', 'One'), batch('b2', 'Two')] } });
    renderAt('/batches/b2', <SidebarBatches />);
    expect(await screen.findByRole('button', { name: 'Two' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('button', { name: 'One' })).not.toHaveAttribute('aria-current');
  });

  it('makes a new batch through the Batches page, and asks again when its list changes', async () => {
    listBatches.mockResolvedValue({ data: { results: [] } });
    renderAt('/images', <SidebarBatches />);
    await vi.waitFor(() => expect(listBatches).toHaveBeenCalledTimes(1));
    useBatchesStore.setState({ items: [batch('b9', 'Fresh')] });
    await vi.waitFor(() => expect(listBatches).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Add a batch' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/batches|{"create":"batch"}');
  });
});
