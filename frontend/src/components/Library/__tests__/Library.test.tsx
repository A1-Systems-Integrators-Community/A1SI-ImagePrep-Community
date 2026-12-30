// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import ImportImagesButton from '../ImportImagesButton';
import LibraryCommands from '../LibraryCommands';
import BackupsNote from '../BackupsNote';
import TransferResultDialog from '../TransferResultDialog';
import { useAuthStore } from '@/store/auth';
import { useImagesStore } from '@/store/images';
import { useBatchesStore } from '@/store/batches';
import { useFoldersStore } from '@/store/folders';
import { useNotificationsStore } from '@/store/notifications';
import { useSessionStore } from '@/store/session';
import { useTransfersStore } from '@/store/transfers';
import TransferPanel from '../TransferPanel';
import { clearSessionToken, setSessionToken } from '@/utils/sessionToken';
import type {
  ImageprepShell,
  ShellCommand,
  ShellResult,
  TransferProgress,
} from '@/utils/desktopShell';

/** Who is listening to the menu bar. */
const listeners = new Set<(command: ShellCommand) => void>();
const choose = (command: ShellCommand) => act(() => listeners.forEach((hear) => hear(command)));

const shell = {
  onCommand: (hear: (command: ShellCommand) => void) => {
    listeners.add(hear);
    return () => {
      listeners.delete(hear);
    };
  },
  importImages: vi.fn<ImageprepShell['importImages']>(),
  importFolder: vi.fn<ImageprepShell['importFolder']>(),
  exportLibrary: vi.fn<ImageprepShell['exportLibrary']>(),
  importLibrary: vi.fn<ImageprepShell['importLibrary']>(),
  importOpened: vi.fn<NonNullable<ImageprepShell['importOpened']>>(),
  download: vi.fn<ImageprepShell['download']>(),
  restoreBackup: vi.fn<ImageprepShell['restoreBackup']>(),
  onTransferProgress: (hear: (progress: TransferProgress | null) => void) => {
    progressListeners.add(hear);
    return () => {
      progressListeners.delete(hear);
    };
  },
  cancelTransfer: vi.fn<NonNullable<ImageprepShell['cancelTransfer']>>(),
  resumeTransfer: vi.fn<NonNullable<ImageprepShell['resumeTransfer']>>(),
};
const progressListeners = new Set<(progress: TransferProgress | null) => void>();
/** What the shell tells the page. */
const tell = (progress: TransferProgress | null) =>
  act(() => progressListeners.forEach((hear) => hear(progress)));

const refetchImages = vi.fn(() => Promise.resolve());
const fetchFolders = vi.fn(() => Promise.resolve());
const fetchBatches = vi.fn(() => Promise.resolve());
const context = { sessionToken: 's'.repeat(40), organizationId: 'org-1' };

beforeEach(() => {
  vi.clearAllMocks();
  window.imageprepShell = shell;
  shell.cancelTransfer.mockResolvedValue(true);
  shell.resumeTransfer.mockResolvedValue(null);
  shell.importOpened.mockResolvedValue({ kind: 'cancelled' });
  useTransfersStore.setState({ pending: null, progress: null, cancelling: false, outcome: null });
  useImagesStore.setState({ refetchImages, itemsFrom: null, activeBatchId: null });
  useFoldersStore.setState({ currentFolderId: null, fetchFolders });
  useBatchesStore.setState({ fetchBatches });
  useSessionStore.setState({ phase: 'open' });
  useNotificationsStore.getState().clear();
  setSessionToken(context.sessionToken);
  useAuthStore.setState({ orgId: 'org-1' });
});
afterEach(() => {
  delete window.imageprepShell;
  clearSessionToken();
  useAuthStore.setState({ orgId: null });
});

const answer = (result: ShellResult) => Promise.resolve(result);

/** The buttons of the Images page, with what shows their results (in the layout). */
const renderButtons = (folderId: string | null = null) =>
  render(
    <>
      <ImportImagesButton folderId={folderId} />
      <LibraryCommands />
    </>,
  );

/** A bridge call that answers when the test says so. */
function held() {
  let finish: (result: ShellResult) => void = () => {};
  const promise = new Promise<ShellResult>((resolve) => (finish = resolve));
  return { promise, finish: (result: ShellResult) => act(async () => finish(result)) };
}

const imported = (more: Partial<Extract<ShellResult, { kind: 'imported' }>> = {}): ShellResult => ({
  kind: 'imported',
  imported: 0,
  duplicates: 0,
  refused: [],
  ...more,
});

describe('in a plain browser', () => {
  it('shows none of it', () => {
    delete window.imageprepShell;
    const { container } = render(
      <>
        <ImportImagesButton folderId={null} />
        <LibraryCommands />
        <TransferPanel />
        <BackupsNote />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('BackupsNote', () => {
  it('is a read-only note in the desktop app', () => {
    render(<BackupsNote />);
    expect(screen.getByText('Backups')).toBeInTheDocument();
    expect(screen.getByText(/keeps the last three/)).toBeInTheDocument();
  });
});

describe('File > Restore a Backup', () => {
  const restore = () => {
    render(<LibraryCommands />);
    choose('restore-backup');
  };

  it('asks the shell with only the session and the organization, and says the app restarts', async () => {
    shell.restoreBackup.mockReturnValue(answer({ kind: 'restored' }));
    restore();
    expect(await screen.findByText(/ImagePrep is restarting/)).toBeInTheDocument();
    expect(shell.restoreBackup).toHaveBeenCalledWith(context);
  });

  it('says why a restore did not happen', async () => {
    shell.restoreBackup.mockReturnValue(answer({ kind: 'error', code: 'not_a_backup' }));
    restore();
    expect(await screen.findByText(/not a sound backup/)).toBeInTheDocument();
  });
});

describe('ImportImagesButton', () => {
  it('sends only the session, the organization and the folder; reports counts and refusals', async () => {
    shell.importImages.mockReturnValue(
      answer({
        kind: 'imported',
        imported: 2,
        duplicates: 1,
        refused: [{ name: 'notes.txt', code: 'unsupported_type' }],
      }),
    );
    renderButtons('f-1');
    fireEvent.click(screen.getByRole('button', { name: 'Import images…' }));
    expect(await screen.findByText('Imported 3 images.')).toBeInTheDocument();
    expect(shell.importImages).toHaveBeenCalledWith({ ...context, folderId: 'f-1' });
    // a picture another folder has is stored too, and said so
    expect(screen.getByText(/1 image was already in your library/)).toHaveTextContent(
      '(Duplicate)',
    );
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
    expect(screen.getByText('This kind of file isn’t supported.')).toBeInTheDocument();
    expect(refetchImages).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByText('Imported 3 images.')).toBeNull());
  });

  it('says nothing when the user cancels the dialog', async () => {
    shell.importImages.mockReturnValue(answer({ kind: 'cancelled' }));
    renderButtons();
    fireEvent.click(screen.getByRole('button', { name: 'Import images…' }));
    await waitFor(() => expect(shell.importImages).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Import images…' })).toBeEnabled(),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(refetchImages).not.toHaveBeenCalled();
  });

  it('shows an error in words, and reloads: some pictures may have been stored first', async () => {
    shell.importImages.mockReturnValue(answer({ kind: 'error', code: 'engine_restarted' }));
    renderButtons();
    fireEvent.click(screen.getByRole('button', { name: 'Import images…' }));
    expect(await screen.findByText(/restart part of itself/)).toBeInTheDocument();
    expect(refetchImages).toHaveBeenCalled();
  });

  it('is disabled while the call runs, and is refused without a session or when the bridge throws', async () => {
    const work = held();
    shell.importImages.mockReturnValueOnce(work.promise);
    renderButtons();
    fireEvent.click(screen.getByRole('button', { name: 'Import images…' }));
    // no dialog of the page's over the native one
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Import images…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Import folder…' })).toBeDisabled();
    await work.finish(imported());
    expect(await screen.findByText('No images were imported.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    shell.importImages.mockRejectedValueOnce(new Error('ipc'));
    fireEvent.click(screen.getByRole('button', { name: 'Import images…' }));
    expect(await screen.findByText('The app refused this request.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    clearSessionToken();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Import images…' }));
    expect(await screen.findByText('The app refused this request.')).toBeInTheDocument();
  });
});

describe('importing a folder', () => {
  it('sends no path, says what was left out and refused, and reloads even for copies only', async () => {
    shell.importFolder.mockReturnValue(
      answer({
        kind: 'imported',
        imported: 0,
        duplicates: 2,
        refused: [{ name: 'bad.png', code: 'import_failed' }],
        refusedMore: 40,
        skipped: {
          unsupported: 3,
          symlink: 1,
          package: 1,
          system_folder: 2,
          not_regular: 1,
          unreadable: 2,
          too_deep: 1,
          inside_library: 1,
          toString: 4,
          hidden: 0,
        },
      }),
    );
    renderButtons('f-2');
    fireEvent.click(screen.getByRole('button', { name: 'Import folder…' }));
    expect(await screen.findByText('Imported 2 images.')).toBeInTheDocument();
    expect(shell.importFolder).toHaveBeenCalledWith({ ...context, folderId: 'f-2' });
    expect(screen.getByText(/^Left out:/)).toHaveTextContent(
      'Left out: 3 files of another kind; 1 link, which ImagePrep doesn’t follow; ' +
        '1 app or photo library; 2 system folders; 1 special file; 2 items that couldn’t be read; ' +
        '1 folder nested too deeply; ImagePrep’s own data folder.',
    );
    expect(screen.getByText('41 items could not be imported')).toBeInTheDocument();
    expect(screen.getByText('and 40 others.')).toBeInTheDocument();
    expect(screen.getByText('The file could not be imported.')).toBeInTheDocument();
    expect(refetchImages).toHaveBeenCalled();
    expect(fetchFolders).toHaveBeenCalledWith(null);
  });

  it('is a File menu command too, into the open folder', async () => {
    useFoldersStore.setState({ currentFolderId: 'f-9' });
    shell.importFolder.mockReturnValue(
      answer({ kind: 'imported', imported: 2, duplicates: 0, refused: [] }),
    );
    render(<LibraryCommands />);
    choose('import-folder');
    expect(await screen.findByText('Imported 2 images.')).toBeInTheDocument();
    expect(screen.queryByText(/Left out/)).toBeNull();
    expect(shell.importFolder).toHaveBeenCalledWith({ ...context, folderId: 'f-9' });
    expect(refetchImages).toHaveBeenCalled();
    expect(fetchFolders).toHaveBeenCalledWith('f-9');
  });

  it('words a folder that is too big', async () => {
    shell.importFolder.mockReturnValue(
      answer({ kind: 'error', code: 'folder_too_large', status: 400 }),
    );
    renderButtons();
    fireEvent.click(screen.getByRole('button', { name: 'Import folder…' }));
    expect(await screen.findByText(/holds too much to import at once/)).toBeInTheDocument();
  });
});

describe('a partial import', () => {
  it('shows the counts and the error, and reloads the list', async () => {
    shell.importImages.mockReturnValueOnce(
      answer({
        kind: 'imported',
        imported: 500,
        duplicates: 0,
        refused: [],
        error: { code: 'insufficient_space', status: 507 },
      }),
    );
    renderButtons();
    fireEvent.click(screen.getByRole('button', { name: 'Import images…' }));
    expect(await screen.findByText('Imported 500 images.')).toBeInTheDocument();
    expect(screen.getByText(/stopped early: There is not enough free space/)).toBeInTheDocument();
    expect(refetchImages).toHaveBeenCalled();
  });
});

describe('refused names', () => {
  it('are isolated from the text around them, and a busy bridge is worded', async () => {
    shell.importImages.mockReturnValueOnce(
      answer({
        kind: 'imported',
        imported: 0,
        duplicates: 0,
        refused: [{ name: 'evil.txt', code: 'unsupported_type' }],
      }),
    );
    renderButtons();
    fireEvent.click(screen.getByRole('button', { name: 'Import images…' }));
    const name = await screen.findByText('evil.txt');
    expect(getComputedStyle(name).unicodeBidi).toBe('isolate');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    shell.importImages.mockReturnValueOnce(answer({ kind: 'error', code: 'busy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import images…' }));
    expect(await screen.findByText(/busy with something else/)).toBeInTheDocument();
  });
});

describe('the library’s menu commands', () => {
  it('exports and reports the counts, the size and the files that were missing', async () => {
    shell.exportLibrary.mockReturnValue(
      answer({
        kind: 'exported',
        counts: { images: 3, history_rows: 9 },
        bytes: 2048,
        missingFiles: 1,
      }),
    );
    render(<LibraryCommands />);
    choose('export-library');
    expect(
      await screen.findByText(/Library exported: 3 images, 9 history rows \(2(\.0)? KB\)/),
    ).toBeInTheDocument();
    expect(screen.getByText(/1 image file could not be found/)).toBeInTheDocument();
    expect(shell.exportLibrary).toHaveBeenCalledWith(context);
  });

  it.each([
    ['exists', /already exists/],
    ['insufficient_space', /not enough free space/],
  ])('names the export error %s', async (code, text) => {
    shell.exportLibrary.mockReturnValue(answer({ kind: 'error', code, status: 409 }));
    render(<LibraryCommands />);
    choose('export-library');
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('imports, reloads the library and lists what was skipped', async () => {
    shell.importLibrary.mockReturnValue(
      answer({
        kind: 'library-imported',
        counts: { images: 3 },
        duplicates: 2,
        skipped: { invalid_image: 1 },
      }),
    );
    render(<LibraryCommands />);
    choose('import-library');
    expect(await screen.findByText('Library imported: 3 images.')).toBeInTheDocument();
    expect(screen.getByText(/2 images already in your library were skipped/)).toBeInTheDocument();
    expect(
      screen.getByText(/1 item skipped: The file isn’t a readable image\./),
    ).toBeInTheDocument();
    expect(refetchImages).toHaveBeenCalled();
    expect(fetchFolders).toHaveBeenCalled();
    expect(fetchBatches).toHaveBeenCalled();
  });

  it('says a library from a newer version is refused, and reloads anyway (an error can follow a partial import)', async () => {
    shell.importLibrary.mockReturnValue(
      answer({ kind: 'error', code: 'schema_too_new', status: 409 }),
    );
    render(<LibraryCommands />);
    choose('import-library');
    expect(await screen.findByText(/newer version of ImagePrep/)).toBeInTheDocument();
    expect(refetchImages).toHaveBeenCalled();
  });
});

describe('File > Import Images', () => {
  it('imports into the open folder and reloads when something went in', async () => {
    useFoldersStore.setState({ currentFolderId: 'f-9' });
    shell.importImages.mockReturnValue(
      answer({ kind: 'imported', imported: 1, duplicates: 0, refused: [] }),
    );
    render(<LibraryCommands />);
    choose('import-images');
    expect(await screen.findByText('Imported 1 image.')).toBeInTheDocument();
    expect(shell.importImages).toHaveBeenCalledWith({ ...context, folderId: 'f-9' });
    expect(refetchImages).toHaveBeenCalled();
  });

  it('stops listening when the app is locked and the screen goes', () => {
    const { unmount } = render(<LibraryCommands />);
    expect(listeners.size).toBe(1);
    unmount();
    expect(listeners.size).toBe(0);
  });
});

describe('a running import or export', () => {
  const panel = () => screen.queryByRole('region', { name: 'Import and export progress' });

  it('shows how far it has got until it ends, and only while there is something to show', () => {
    render(<TransferPanel />);
    expect(panel()).toBeNull();
    tell({ operation: 'import-folder', done: 0, total: null });
    expect(screen.getByRole('status')).toHaveTextContent('Importing a folder');
    expect(panel()).toHaveTextContent('Looking through the folder…');
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    tell({ operation: 'import-folder', done: 1, total: null });
    expect(panel()).toHaveTextContent('1 picture found');
    tell({ operation: 'import-folder', done: 1200, total: null });
    expect(panel()).toHaveTextContent('1,200 pictures found');
    tell({ operation: 'import-folder', done: 3, total: 12 });
    expect(panel()).toHaveTextContent('3 of 12 files');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
    tell({ operation: 'import-folder', done: 12, total: 12 });
    expect(panel()).toHaveTextContent('Finishing…');
    tell(null);
    expect(panel()).toBeNull();
  });

  it.each([
    ['import-images', 'Importing images'],
    ['export-library', 'Exporting your library'],
    ['import-library', 'Importing a library'],
  ] as const)('names %s', (operation, heading) => {
    render(<TransferPanel />);
    tell({ operation, done: 0, total: null });
    expect(screen.getByRole('status')).toHaveTextContent(heading);
    expect(panel()).toHaveTextContent('Getting ready…');
    tell({ operation, done: 0, total: 1 });
    expect(panel()).toHaveTextContent('0 of 1 file');
  });

  it('is cancelled by its button, once, and says so until it ends', async () => {
    const work = held();
    shell.exportLibrary.mockReturnValue(work.promise);
    render(
      <>
        <LibraryCommands />
        <TransferPanel />
      </>,
    );
    choose('export-library');
    tell({ operation: 'export-library', done: 2, total: 9 });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(shell.cancelTransfer).toHaveBeenCalledWith();
    expect(screen.getByRole('button', { name: 'Cancelling…' })).toBeDisabled();
    // progress that was already on its way does not bring the button back
    tell({ operation: 'export-library', done: 3, total: 9 });
    expect(panel()).toHaveTextContent('Cancelling. Finishing the file in hand…');
    tell(null);
    await work.finish({ kind: 'export-cancelled' });
    expect(panel()).toBeNull();
    expect(await screen.findByText('Export cancelled. No file was written.')).toBeInTheDocument();
    expect(refetchImages).not.toHaveBeenCalled();
  });

  it('carries on when the page it was started from goes, behind the lock screen too', async () => {
    const work = held();
    shell.importFolder.mockReturnValue(work.promise);
    render(<TransferPanel />);
    const page = renderButtons('f-3');
    fireEvent.click(screen.getByRole('button', { name: 'Import folder…' }));
    tell({ operation: 'import-folder', done: 1, total: 4 });
    page.unmount();
    act(() => useSessionStore.setState({ phase: 'locked' }));
    expect(panel()).toHaveTextContent('1 of 4 files');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(shell.cancelTransfer).toHaveBeenCalled();

    tell(null);
    await work.finish(imported({ imported: 2, stopped: 'cancelled' }));
    // nothing is loaded behind the lock screen; the result waits for the person
    expect(refetchImages).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => useSessionStore.setState({ phase: 'open' }));
    render(<LibraryCommands />);
    expect(
      await screen.findByText(
        'Import cancelled. 2 images were imported before you stopped it; they stay in your library.',
      ),
    ).toBeInTheDocument();
  });

  it('is the only one: another is not started, and the person is told why', async () => {
    const work = held();
    shell.exportLibrary.mockReturnValue(work.promise);
    render(<LibraryCommands />);
    choose('export-library');
    for (const command of ['import-images', 'import-folder', 'import-library'] as const) {
      choose(command);
    }
    expect(shell.importImages).not.toHaveBeenCalled();
    expect(shell.importFolder).not.toHaveBeenCalled();
    expect(shell.importLibrary).not.toHaveBeenCalled();
    expect(useNotificationsStore.getState().toasts[0]!.message).toMatch(/still running/);
    await work.finish({ kind: 'cancelled' });
  });

  it('does not ask for a restore meanwhile, so no busy answer is left behind', async () => {
    const work = held();
    shell.importLibrary.mockReturnValue(work.promise);
    render(<LibraryCommands />);
    choose('import-library');
    choose('restore-backup');
    expect(shell.restoreBackup).not.toHaveBeenCalled();
    expect(useNotificationsStore.getState().toasts[0]!.message).toMatch(/still running/);
    await work.finish({ kind: 'cancelled' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is under a dialog, which holds the keyboard', () => {
    render(<TransferPanel />);
    tell({ operation: 'import-images', done: 0, total: 2 });
    expect(Number(getComputedStyle(panel()!).zIndex)).toBeGreaterThan(1200);
    expect(Number(getComputedStyle(panel()!).zIndex)).toBeLessThan(1300);
  });

  it.each([
    ['shown', { kind: 'batch' as const, batchId: 'b-1' }],
    ['still loading', null],
  ])('leaves a batch’s pictures, %s, when an import ends', async (_, itemsFrom) => {
    useImagesStore.setState({ activeBatchId: 'b-1', itemsFrom });
    shell.importImages.mockReturnValue(answer(imported({ imported: 1 })));
    renderButtons();
    fireEvent.click(screen.getByRole('button', { name: 'Import images…' }));
    expect(await screen.findByText('Imported 1 image.')).toBeInTheDocument();
    expect(refetchImages).not.toHaveBeenCalled();
    expect(fetchFolders).toHaveBeenCalled();
  });
});

describe('a page loaded while an import of the last one runs', () => {
  it('shows how far it is, then its result, and loads the lists again', async () => {
    const { promise, finish } = held();
    shell.resumeTransfer.mockReturnValue(
      promise.then((result) => ({ operation: 'import-folder' as const, result })),
    );
    render(
      <>
        <TransferPanel />
        <LibraryCommands />
      </>,
    );
    tell({ operation: 'import-folder', done: 3, total: 9 });
    expect(screen.getByText('3 of 9 files')).toBeInTheDocument();
    await finish(imported({ imported: 9 }));
    expect(await screen.findByText('Imported 9 images.')).toBeInTheDocument();
    expect(screen.queryByText('3 of 9 files')).not.toBeInTheDocument();
    expect(refetchImages).toHaveBeenCalled();
  });

  it('says nothing when there is none, or the shell refuses to say', async () => {
    shell.resumeTransfer.mockRejectedValueOnce(new Error('no'));
    render(<TransferPanel />);
    await act(async () => {});
    expect(useTransfersStore.getState().outcome).toBeNull();
    expect(refetchImages).not.toHaveBeenCalled();
  });
});

describe('what an import says when it ends', () => {
  const show = (result: ShellResult) =>
    render(
      <TransferResultDialog
        state={{ phase: 'result', title: 'Import folder', result }}
        onClose={vi.fn()}
      />,
    );

  it('how many were there already', () => {
    show(imported({ imported: 3, alreadyPresent: 2 }));
    expect(screen.getByRole('alert')).toHaveTextContent('Imported 3 images.');
    expect(
      screen.getByText('2 images were skipped as identical to a picture in this folder.'),
    ).toBeInTheDocument();
  });

  it('that there was nothing new', () => {
    show(imported({ alreadyPresent: 1 }));
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing new to import.');
    expect(
      screen.getByText('1 image was skipped as identical to a picture in this folder.'),
    ).toBeInTheDocument();
  });

  it.each([
    [0, 'Import cancelled before any image was imported.'],
    [1, 'Import cancelled. 1 image was imported before you stopped it; it stays in your library.'],
  ])('that it was cancelled after %i', (count, text) => {
    show(imported({ imported: count, stopped: 'cancelled' }));
    expect(screen.getByRole('alert')).toHaveTextContent(text);
    expect(screen.getByText(/Import again to bring in the rest/)).toBeInTheDocument();
  });

  it.each([
    [2, 'The images imported before that are at the top of your library.'],
    [0, ''],
  ])('that the folder was deleted, after %i images', (count, after) => {
    show(imported({ imported: count, error: { code: 'folder_not_found' } }));
    const text = 'The import stopped early: The folder you were importing into was deleted.';
    expect(screen.getAllByRole('alert')[1]!.textContent).toBe(after ? `${text} ${after}` : text);
  });

  it('that too many pictures were picked', () => {
    show({ kind: 'error', code: 'too_many_files' });
    expect(screen.getByRole('alert')).toHaveTextContent('Pick at most 10,000 pictures at a time.');
  });

  it('what a cancelled library import brought in', () => {
    show({
      kind: 'library-imported',
      counts: { images: 2 },
      duplicates: 0,
      skipped: {},
      stopped: 'cancelled',
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Import cancelled. Brought in before you stopped it: 2 images.',
    );
    expect(
      screen.getByText('Import the same file again to bring in the rest.'),
    ).toBeInTheDocument();
  });
});

describe('TransferResultDialog', () => {
  it('shows nothing while idle or after a cancelled result', () => {
    const { rerender } = render(
      <TransferResultDialog state={{ phase: 'idle' }} onClose={vi.fn()} />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(
      <TransferResultDialog
        state={{ phase: 'result', title: 'x', result: { kind: 'cancelled' } }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('counts a single skipped duplicate and a single missing file in the singular', () => {
    render(
      <TransferResultDialog
        state={{
          phase: 'result',
          title: 'Export library',
          result: { kind: 'exported', counts: {}, bytes: 0, missingFiles: 1 },
        }}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText(/exported: nothing/)).toBeInTheDocument();
    expect(screen.getByText(/was left out/)).toBeInTheDocument();
  });
});

describe('a library opened from the system', () => {
  it('is asked for once the app is on screen, and again when the shell says that one came', async () => {
    render(<LibraryCommands />);
    await waitFor(() => expect(shell.importOpened).toHaveBeenCalledTimes(1));
    expect(shell.importOpened).toHaveBeenCalledWith(context);
    // None waits: nothing is shown, and nothing else is held up
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useTransfersStore.getState()).toMatchObject({ pending: null, outcome: null });

    shell.importOpened.mockResolvedValue({
      kind: 'library-imported',
      counts: { images: 3 },
      duplicates: 0,
      skipped: {},
    });
    choose('open-library');
    expect(await screen.findByRole('dialog')).toHaveTextContent('Import library');
    expect(refetchImages).toHaveBeenCalled();
    expect(fetchBatches).toHaveBeenCalled();
  });

  it('leaves the result of an import that ended behind the lock where it is', async () => {
    const outcome = { title: 'Import images', result: { kind: 'error', code: 'failed' } } as const;
    useTransfersStore.setState({ outcome });
    render(<LibraryCommands />);
    await waitFor(() => expect(shell.importOpened).toHaveBeenCalled());
    await act(async () => {});
    expect(useTransfersStore.getState().outcome).toEqual(outcome);
    // Until the next one is under way
    act(() =>
      useTransfersStore
        .getState()
        .setProgress({ operation: 'import-library', done: 0, total: null }),
    );
    expect(useTransfersStore.getState().outcome).toBeNull();
  });
});
