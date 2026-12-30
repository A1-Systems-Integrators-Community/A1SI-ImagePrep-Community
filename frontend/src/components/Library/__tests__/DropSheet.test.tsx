// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setPageModule } from '@/modules';
import DropSheet from '../DropSheet';

const runTransfer = vi.fn();
vi.mock('@/store/transfers', () => ({
  useTransfersStore: { getState: () => ({ run: runTransfer }) },
}));

/** Files dragged in from outside, over the window: the sheet comes up and takes the drop. */
function dragFilesIn(): HTMLElement {
  act(() => {
    window.dispatchEvent(
      Object.assign(new Event('dragenter', { bubbles: true }), {
        dataTransfer: { types: ['Files'] },
      }),
    );
  });
  return screen.getByTestId('drop-sheet');
}

const dropped = { dataTransfer: { types: ['Files'], files: [new File(['x'], 'a.jpg')] } };

describe('DropSheet', () => {
  beforeEach(() => {
    runTransfer.mockReset();
    setPageModule({});
  });
  afterEach(() => {
    delete window.imageprepShell;
  });

  it('takes no room on the page until files are dragged over the window', () => {
    render(<DropSheet folderId={null} />);
    expect(screen.queryByTestId('drop-sheet')).not.toBeInTheDocument();
    expect(screen.queryByText(/drop to add/i)).not.toBeInTheDocument();
    dragFilesIn();
    expect(screen.getByText('Drop to add to your library')).toBeInTheDocument();
  });

  it('names the folder the files will go into', () => {
    render(<DropSheet folderId="f1" destination="Client work" />);
    dragFilesIn();
    expect(screen.getByText('Drop to add to Client work')).toBeInTheDocument();
  });

  it("ignores a drag that carries no files (the app's own cards)", () => {
    render(<DropSheet folderId={null} />);
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event('dragenter', { bubbles: true }), {
          dataTransfer: { types: ['text/plain'] },
        }),
      );
    });
    expect(screen.queryByTestId('drop-sheet')).not.toBeInTheDocument();
  });

  it('takes the sheet down when the drag leaves the window, counting every element crossed', () => {
    render(<DropSheet folderId={null} />);
    const drag = (type: string) =>
      act(() => {
        window.dispatchEvent(
          Object.assign(new Event(type, { bubbles: true }), { dataTransfer: { types: ['Files'] } }),
        );
      });
    drag('dragenter');
    drag('dragenter'); // an element inside the window
    drag('dragleave'); // out of it again: still over the window
    expect(screen.getByTestId('drop-sheet')).toBeInTheDocument();
    drag('dragleave');
    expect(screen.queryByTestId('drop-sheet')).not.toBeInTheDocument();
  });

  it('takes the sheet down when the drag leaves the window for nowhere, on Escape and when the drag ends', () => {
    render(<DropSheet folderId={null} />);
    const fire = (type: string, extra: Record<string, unknown> = {}) =>
      act(() => {
        window.dispatchEvent(
          Object.assign(new Event(type, { bubbles: true }), {
            dataTransfer: { types: ['Files'] },
            ...extra,
          }),
        );
      });
    // An element's own leave event never came (it was removed mid-drag): leaving the window still ends it
    fire('dragenter');
    fire('dragenter');
    fire('dragleave', { relatedTarget: null });
    expect(screen.queryByTestId('drop-sheet')).not.toBeInTheDocument();
    fire('dragenter');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(screen.queryByTestId('drop-sheet')).not.toBeInTheDocument();
    fire('dragenter');
    fire('dragend');
    expect(screen.queryByTestId('drop-sheet')).not.toBeInTheDocument();
  });

  it('says what it takes, a module’s file types too', () => {
    render(<DropSheet folderId={null} />);
    dragFilesIn();
    expect(
      screen.getByText(
        'Images and folders of images. JPEG, PNG, WebP, AVIF and TIFF (up to 50 MB).',
      ),
    ).toBeInTheDocument();
    cleanup();
    setPageModule({ DropTypes: () => 'And sketches.' });
    render(<DropSheet folderId={null} />);
    dragFilesIn();
    expect(screen.getByText('Images and folders of images. And sketches.')).toBeInTheDocument();
  });

  it('hands a drop to the shell, which has its paths, with the folder it goes into', () => {
    const context = { sessionToken: 't'.repeat(43), organizationId: 'org-1' };
    const importDropped = vi.fn().mockResolvedValue({ kind: 'cancelled' });
    window.imageprepShell = { importImages: vi.fn(), importDropped } as never;
    runTransfer.mockImplementation((_operation, call) => call(context));
    render(<DropSheet folderId="folder-1" />);
    fireEvent.drop(dragFilesIn(), dropped);
    expect(runTransfer).toHaveBeenCalledWith('import-images', expect.any(Function));
    expect(importDropped).toHaveBeenCalledWith({ ...context, folderId: 'folder-1' });
    expect(screen.queryByTestId('drop-sheet')).not.toBeInTheDocument();
  });

  it('only goes away when there is no shell to hand it to', () => {
    render(<DropSheet folderId={null} />);
    fireEvent.drop(dragFilesIn(), dropped);
    expect(runTransfer).not.toHaveBeenCalled();
    expect(screen.queryByTestId('drop-sheet')).not.toBeInTheDocument();
  });
});
