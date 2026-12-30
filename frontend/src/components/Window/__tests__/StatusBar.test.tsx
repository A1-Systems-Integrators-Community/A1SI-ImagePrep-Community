// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import StatusBar from '../StatusBar';
import { setPageModule } from '@/modules';
import { useBatchesStore } from '@/store/batches';
import { useFoldersStore } from '@/store/folders';
import { useImagesStore } from '@/store/images';
import type { Folder, Image } from '@/types';

const image = (id: string) => ({ id, filename: `${id}.jpg` }) as Image;
const folder = (name: string) => ({ id: name, name }) as Folder;

afterEach(() => {
  setPageModule({});
  useImagesStore.getState().reset();
  useFoldersStore.getState().reset();
  useBatchesStore.getState().reset();
});

describe('StatusBar', () => {
  it('says where the images are and how many, and counts the selection', () => {
    useImagesStore.setState({
      items: [image('a'), image('b'), image('c')],
      total: 120,
      selectedIds: new Set(['a', 'b']),
    });
    useFoldersStore.setState({ breadcrumb: [folder('Client work'), folder('Spring')] });
    render(<StatusBar pathname="/images" />);
    expect(screen.getByTestId('status-scene')).toHaveTextContent(
      'Client work / Spring · 120 images · 2 selected',
    );
  });

  it('counts nothing until a list has arrived, and after one failed', () => {
    render(<StatusBar pathname="/images" />);
    expect(screen.getByTestId('status-scene')).toBeEmptyDOMElement();
    act(() => useImagesStore.setState({ items: [image('a')], total: 1, error: 'Down' }));
    expect(screen.getByTestId('status-scene')).toBeEmptyDOMElement();
  });

  it('says matching images for the whole library under a search, not the open folder', () => {
    useImagesStore.setState({
      items: [image('a')],
      total: 3,
      listParams: { search: 'sun' },
    });
    useFoldersStore.setState({ breadcrumb: [folder('Client work')] });
    render(<StatusBar pathname="/images" />);
    expect(screen.getByTestId('status-scene')).toHaveTextContent(/^Library · 3 matching images$/);
  });

  it('names the library at the root and leaves the selection out when there is none', () => {
    useImagesStore.setState({ items: [image('a')], total: 1 });
    render(<StatusBar pathname="/images" />);
    expect(screen.getByTestId('status-scene')).toHaveTextContent(/^Library · 1 image$/);
  });

  it('counts only the selected pictures this list shows', () => {
    useImagesStore.setState({ items: [image('a')], total: 1, selectedIds: new Set(['x', 'a']) });
    render(<StatusBar pathname="/images" />);
    expect(screen.getByTestId('status-scene')).toHaveTextContent('1 selected');
  });

  it('counts no batches before the list has arrived', () => {
    render(<StatusBar pathname="/batches" />);
    expect(screen.getByTestId('status-scene')).toBeEmptyDOMElement();
  });

  it('counts batches on the batch list, from the whole list when it knows', () => {
    useBatchesStore.setState({ items: [], total: 12 });
    render(<StatusBar pathname="/batches" />);
    expect(screen.getByTestId('status-scene')).toHaveTextContent('12 batches');
  });

  it('is text alone, and holds what a module adds: its scene on its own page, and its item', () => {
    render(<StatusBar pathname="/sketches" />);
    expect(screen.getByTestId('status-scene')).toBeEmptyDOMElement();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();

    setPageModule({
      useScene: (pathname) => (pathname === '/sketches' ? ['4 sketches'] : []),
      StatusItem: () => <button type="button">More</button>,
    });
    render(<StatusBar pathname="/sketches" />);
    expect(screen.getByTestId('status-scene')).toHaveTextContent('4 sketches');
    expect(screen.getByRole('button', { name: 'More' })).toBeInTheDocument();
  });

  it('has no scene on a page that is not a list', () => {
    render(<StatusBar pathname="/images/abc" />);
    expect(screen.getByTestId('status-scene')).toBeEmptyDOMElement();
  });
});
