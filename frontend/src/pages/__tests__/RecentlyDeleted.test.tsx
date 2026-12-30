// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import RecentlyDeleted from '../RecentlyDeleted';
import * as api from '@/api/endpoints';
import { setPageModule, type DeletedGroup } from '@/modules';
import { useNotificationsStore } from '@/store/notifications';
import type { Image } from '@/types';

vi.mock('@/api/endpoints', () => ({
  listDeletedImages: vi.fn(),
  restoreImages: vi.fn(),
}));

const image = (id: string, filename: string, thumbnail: string | null = null) =>
  ({
    id,
    filename,
    purge_at: '2027-01-20T12:00:00Z',
    thumbnails: { '96': null, '200': thumbnail, '400': null },
  }) as unknown as Image;
/** Something else a module keeps, with its own way back. */
const restoreSketch = vi.fn<() => Promise<string>>();
const sketches: DeletedGroup = {
  title: 'Sketches',
  label: 'Deleted sketches',
  items: [
    {
      id: 's1',
      name: 'tree.sketch',
      purgeAt: '2027-01-02T12:00:00Z',
      icon: null,
      restore: restoreSketch,
      failed: 'Failed to restore the sketch',
    },
  ],
};

const answer = <T,>(data: T) => ({ data }) as never;
const page = (results: Image[], next: string | null = null, count = results.length) =>
  answer({ results, next, previous: null, count });

function renderPage() {
  return render(
    <MemoryRouter>
      <RecentlyDeleted />
    </MemoryRouter>,
  );
}

const toasts = () => useNotificationsStore.getState().toasts.map((t) => t.message);

beforeEach(() => {
  setPageModule({});
  useNotificationsStore.setState({ toasts: [] });
  vi.mocked(api.listDeletedImages).mockResolvedValue(
    page([image('a', 'a.png', '/thumb-a'), image('b', 'b.png')]),
  );
  vi.mocked(api.restoreImages).mockImplementation(async (ids) =>
    answer({ detail: '', restored_count: ids.length }),
  );
});

describe('Recently deleted', () => {
  it('lists what can be restored and when each is erased', async () => {
    renderPage();
    const images = await screen.findByRole('region', { name: 'Deleted images' });
    expect(within(images).getByText('a.png')).toBeInTheDocument();
    expect(within(images).getAllByText(/^Erased on .*2027/)).toHaveLength(2);
    expect(images.querySelector('img')).toHaveAttribute('src', '/thumb-a');
    expect(screen.getAllByRole('region')).toEqual([images]);
  });

  it('restores one image and reads the list again', async () => {
    renderPage();
    await screen.findByText('a.png');
    vi.mocked(api.listDeletedImages).mockResolvedValue(page([image('b', 'b.png')]));
    await userEvent.click(screen.getByRole('button', { name: 'Restore a.png' }));
    await waitFor(() => expect(screen.queryByText('a.png')).toBeNull());
    expect(api.restoreImages).toHaveBeenCalledWith(['a']);
    expect(toasts()).toEqual(['Image restored']);
  });

  it('stays busy until the lists have been read again', async () => {
    renderPage();
    await screen.findByText('a.png');
    let listed: (value: never) => void = () => {};
    vi.mocked(api.listDeletedImages).mockReturnValue(
      new Promise((resolve) => {
        listed = resolve;
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Restore a.png' }));
    await waitFor(() => expect(toasts()).toEqual(['Image restored']));
    expect(screen.getByRole('button', { name: 'Restore a.png' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Restore all images' })).toBeDisabled();

    listed(page([image('b', 'b.png')]));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Restore b.png' })).toBeEnabled(),
    );
  });

  it('restores all the images shown', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Restore all images' }));
    await waitFor(() => expect(toasts()).toEqual(['Restored 2 images']));
    expect(api.restoreImages).toHaveBeenCalledWith(['a', 'b']);
  });

  it('says so when an image was past its time', async () => {
    vi.mocked(api.restoreImages).mockResolvedValue(answer({ detail: '', restored_count: 0 }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Restore a.png' }));
    await waitFor(() => expect(toasts()).toEqual(['Failed to restore']));
  });

  it('loads the next page by its cursor', async () => {
    vi.mocked(api.listDeletedImages).mockResolvedValueOnce(
      page([image('a', 'a.png')], '/api/v1/images/?cursor=xyz', 2),
    );
    vi.mocked(api.listDeletedImages).mockResolvedValueOnce(page([image('b', 'b.png')]));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('b.png')).toBeInTheDocument();
    expect(screen.getByText('a.png')).toBeInTheDocument();
    expect(api.listDeletedImages).toHaveBeenLastCalledWith('xyz');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('keeps the page when the next one fails', async () => {
    vi.mocked(api.listDeletedImages).mockResolvedValueOnce(
      page([image('a', 'a.png')], '/api/v1/images/?cursor=xyz', 2),
    );
    vi.mocked(api.listDeletedImages).mockRejectedValueOnce(new Error('down'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(toasts()).toEqual(['Failed to load more']));
    expect(screen.getByText('a.png')).toBeInTheDocument();
  });

  it('is empty when nothing was deleted, a kind with nothing in it included', async () => {
    setPageModule({ deleted: async () => [{ ...sketches, items: [] }] });
    vi.mocked(api.listDeletedImages).mockResolvedValue(page([]));
    renderPage();
    expect(await screen.findByText('Nothing was deleted lately')).toBeInTheDocument();
    expect(screen.queryByText('Sketches')).toBeNull();
  });

  it('lists what a module keeps too, restores it its own way, and says why it could not', async () => {
    const deleted = vi.fn(async () => [sketches]);
    setPageModule({ deleted });
    restoreSketch.mockResolvedValueOnce('Sketch restored');
    renderPage();
    const region = await screen.findByRole('region', { name: 'Deleted sketches' });
    expect(within(region).getByText(/^Erased on .*2027/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Restore tree.sketch' }));
    await waitFor(() => expect(toasts()).toEqual(['Sketch restored']));
    // The lists are read again: what is shown is what the engine has
    expect(deleted).toHaveBeenCalledTimes(2);

    useNotificationsStore.setState({ toasts: [] });
    restoreSketch.mockRejectedValueOnce(new Error('down'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Restore tree.sketch' })).toBeEnabled(),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Restore tree.sketch' }));
    await waitFor(() => expect(toasts()).toEqual(['Failed to restore the sketch']));
  });

  it('offers to try again after a failure', async () => {
    vi.mocked(api.listDeletedImages).mockRejectedValueOnce(new Error('down'));
    renderPage();
    expect(await screen.findByText('Failed to load what was deleted')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('a.png')).toBeInTheDocument();
    expect(screen.queryByText('Failed to load what was deleted')).toBeNull();
  });
});
