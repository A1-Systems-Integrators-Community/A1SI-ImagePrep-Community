// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** Electron side of the bridge: the native dialogs and the IPC handlers. Needs a running Electron (smoke test). */
import { app, dialog, ipcMain, Menu, nativeImage, Tray, type BrowserWindow } from 'electron';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { APP_NAME, iconFile, trayMenu } from '../branding';
import { addedChannel } from '../modules';
import { revealingFirst } from '../instance';
import { createFrameHandlers, type FrameDeps } from '../frame';
import type { NotOpened } from '../opened';
import { lastFolders, type FolderKind, type LastFolders } from '../remembered';
import type { EngineView } from '../sidecar/state';
import type { MakeTray } from '../tray';
import { CHANNELS } from './channels';
import { IMAGE_EXTENSIONS } from './validate';
import {
  createBridge,
  restoreWarning,
  type BridgeDeps,
  type Dialogs,
  type IpcEventLike,
} from './handlers';

type SystemFolder = Parameters<typeof app.getPath>[0];

const NOT_OPENED: Record<NotOpened | 'busy', string> = {
  missing: 'The file could not be found.',
  not_a_file: 'It is not an ImagePrep library.',
  no_answer: 'The disk or the server it is on doesn’t answer.',
  changed: 'The file changed while you were asked about it. Open it again.',
  busy: 'ImagePrep is still busy with an import, an export, a download or a restore. Open the file again once that is done.',
};

/** As the system's file window says it, near enough. */
const size = (bytes: number): string =>
  bytes < 1e6
    ? `${Math.max(1, Math.round(bytes / 1e3))} KB`
    : bytes < 1e9
      ? `${Math.round(bytes / 1e6)} MB`
      : `${(bytes / 1e9).toFixed(1)} GB`;

export function nativeDialogs(
  window: BrowserWindow,
  folders: LastFolders = lastFolders(),
): Dialogs {
  /** What was chosen, whose folder is where the next one of its kind opens. */
  const chosen = (
    answer: { canceled: boolean; filePath?: string; filePaths?: string[] },
    kind: FolderKind,
  ): string | null => {
    const file = answer.canceled ? null : (answer.filePath ?? answer.filePaths?.[0]);
    if (!file) return null;
    folders.used(kind, path.dirname(file));
    return file;
  };
  /** Where a dialog opens: the last folder of its kind, else the person's own (GTK would take the app's working folder). */
  const place = async (
    kind: FolderKind,
    home: SystemFolder = kind === 'pictures' ? 'pictures' : 'downloads',
  ): Promise<string> => (await folders.get(kind)) ?? app.getPath(home);
  const placed = async (kind: FolderKind, name: string): Promise<string> =>
    path.join(await place(kind), name);
  const dialogs: Dialogs = {
    async pickImages() {
      const answer = await dialog.showOpenDialog(window, {
        title: 'Import images',
        defaultPath: await place('pictures'),
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: 'Images', extensions: IMAGE_EXTENSIONS },
          { name: 'All files', extensions: ['*'] },
        ],
      });
      if (answer.canceled) return null;
      if (answer.filePaths[0]) folders.used('pictures', path.dirname(answer.filePaths[0]));
      return answer.filePaths;
    },
    async pickFile({ title, filters, folder, home }) {
      const answer = await dialog.showOpenDialog(window, {
        title,
        defaultPath: await place(folder, home as SystemFolder),
        properties: ['openFile'],
        filters,
      });
      return chosen(answer, folder);
    },
    async pickFolder() {
      const answer = await dialog.showOpenDialog(window, {
        title: 'Import folder',
        defaultPath: await place('pictures'),
        properties: ['openDirectory'],
      });
      // The folder it is in, so that the next one is beside it
      return chosen(answer, 'pictures');
    },
    async confirmDrop(kind, paths) {
      const many = paths.length > 1;
      const answer = await dialog.showMessageBox(window, {
        type: 'question',
        title: 'A1SI ImagePrep',
        message:
          kind === 'network'
            ? 'Import from a network location?'
            : many
              ? `Import these ${paths.length} folders?`
              : 'Import this folder?',
        detail: paths.join('\n'),
        buttons: ['Cancel', 'Import'],
        defaultId: 0,
        cancelId: 0,
      });
      return answer.response === 1;
    },
    async pickExportTarget() {
      const answer = await dialog.showSaveDialog(window, {
        title: 'Export library',
        defaultPath: await placed('libraries', 'ImagePrep library.imageprep'),
        filters: [{ name: 'ImagePrep library', extensions: ['imageprep'] }],
      });
      return chosen(answer, 'libraries');
    },
    async pickLibraryFile() {
      const answer = await dialog.showOpenDialog(window, {
        title: 'Import library',
        defaultPath: await place('libraries'),
        properties: ['openFile'],
        filters: [{ name: 'ImagePrep library', extensions: ['imageprep'] }],
      });
      return chosen(answer, 'libraries');
    },
    // The headlines are ours alone: a file's name can hold a whole sentence, and belongs on a line that says it is one
    async confirmLibrary({ name, folder, bytes, others, profile }) {
      const answer = await dialog.showMessageBox(window, {
        type: 'question',
        title: APP_NAME,
        message: 'Import this library?',
        detail: [
          [
            `File: ${name}`,
            `Folder: ${folder}`,
            `Size: ${size(bytes)}`,
            ...(profile ? [`Into the profile: ${profile}`] : []),
          ].join('\n'),
          'Everything in it is added to your library. Nothing of yours is replaced, but an import can’t be undone.',
          'If someone else made this file, their pictures come with it: import it only if you know where it is from.',
          ...(others > 0 ? ['Other libraries were opened with it. Open them one at a time.'] : []),
        ].join('\n\n'),
        buttons: ['Cancel', 'Import'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return answer.response === 1;
    },
    async openFailed(name, why) {
      await dialog.showMessageBox(window, {
        type: 'warning',
        title: APP_NAME,
        message: 'The library was not opened',
        detail: `File: ${name}\n\n${NOT_OPENED[why]}`,
        buttons: ['OK'],
      });
    },
    async pickSaveTarget(suggested) {
      const extension = path.extname(suggested).slice(1);
      const answer = await dialog.showSaveDialog(window, {
        title: 'Save file',
        defaultPath: await placed('saved', suggested),
        filters: [
          ...(extension ? [{ name: extension.toUpperCase(), extensions: [extension] }] : []),
          { name: 'All files', extensions: ['*'] },
        ],
      });
      return chosen(answer, 'saved');
    },
    async pickBackup(folder) {
      const answer = await dialog.showOpenDialog(window, {
        title: 'Restore a backup',
        defaultPath: folder,
        properties: ['openFile'],
        filters: [{ name: 'ImagePrep backup', extensions: ['sqlite3'] }],
      });
      return answer.canceled ? null : (answer.filePaths[0] ?? null);
    },
    async confirmRestore(name) {
      const answer = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'Restore a backup',
        message: 'Restore this backup?',
        detail: restoreWarning(name),
        buttons: ['Cancel', 'Restore'],
        defaultId: 0,
        cancelId: 0,
      });
      return answer.response === 1;
    },
    async restoreDone(restored) {
      await dialog.showMessageBox(window, {
        type: restored ? 'info' : 'error',
        title: 'Restore a backup',
        message: restored ? 'The backup was restored' : 'The restore did not work',
        detail: restored
          ? 'ImagePrep restarts now.'
          : 'Your library was not replaced. ImagePrep restarts now.',
        buttons: ['OK'],
      });
    },
    async engineFailed(message, canRestore) {
      const choices = canRestore
        ? (['retry', 'restore', 'quit'] as const)
        : (['retry', 'quit'] as const);
      const labels = { retry: 'Try again', restore: 'Restore a Backup…', quit: 'Quit' };
      const answer = await dialog.showMessageBox(window, {
        type: 'error',
        title: 'A1SI ImagePrep',
        message: 'ImagePrep’s engine stopped',
        detail: message,
        buttons: choices.map((choice) => labels[choice]),
        defaultId: 0,
        cancelId: choices.length - 1,
      });
      return choices[answer.response] ?? 'quit';
    },
    async pageFailed() {
      const answer = await dialog.showMessageBox(window, {
        type: 'error',
        title: 'A1SI ImagePrep',
        message: 'The window stopped working',
        detail: 'Your library is safe, and an import or export that was running goes on.',
        buttons: ['Reload', 'Quit'],
        defaultId: 0,
        cancelId: 1,
      });
      return answer.response === 0 ? 'reload' : 'quit';
    },
    async pageStuck(answered) {
      const answer = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'A1SI ImagePrep',
        message: 'The window is not responding',
        detail:
          'It may only need a moment. Reloading shows it afresh: your library is safe, and an import or export that is running goes on.',
        buttons: ['Wait', 'Reload'],
        defaultId: 0,
        cancelId: 0,
        signal: answered,
      });
      return answer.response === 1 ? 'reload' : 'wait';
    },
  };
  return revealingFirst(window, dialogs);
}

/** Registers the window's three calls; the returned function removes them. */
export function registerFrame(deps: FrameDeps): () => void {
  const frame = createFrameHandlers(deps);
  ipcMain.handle(CHANNELS.setTheme, (event, appearance: unknown) =>
    frame.setTheme(event as unknown as IpcEventLike, appearance),
  );
  ipcMain.handle(CHANNELS.popupMenu, (event) => frame.popupMenu(event as unknown as IpcEventLike));
  ipcMain.handle(CHANNELS.getAccent, (event) => frame.accent(event as unknown as IpcEventLike));
  return () => {
    ipcMain.removeHandler(CHANNELS.setTheme);
    ipcMain.removeHandler(CHANNELS.popupMenu);
    ipcMain.removeHandler(CHANNELS.getAccent);
  };
}

/** Answers a new page's question where the engine stands; every change is sent (`sidecar/state.ts`). */
export function registerEngineState(
  fromApp: (event: IpcEventLike) => boolean,
  view: () => EngineView,
): () => void {
  ipcMain.handle(CHANNELS.engineState, (event) =>
    fromApp(event as unknown as IpcEventLike) ? view() : null,
  );
  return () => ipcMain.removeHandler(CHANNELS.engineState);
}

export interface Registered {
  /** Whether an import, export, download or restore is under way. */
  working(): boolean;
  /** Whether a library file that just came was refused, for something else runs; else the page may be told of it. */
  refuseOpened(): boolean;
  /** The window's page died or was replaced: the next one may ask for what it waited for. */
  pageGone(): void;
  /** Removes the handlers and stops the downloads. */
  dispose(): Promise<void>;
}

export function registerBridge(deps: BridgeDeps): Registered {
  const bridge = createBridge(deps);
  const handlers = {
    [CHANNELS.importImages]: bridge.importImages,
    [CHANNELS.importFolder]: bridge.importFolder,
    [CHANNELS.exportLibrary]: bridge.exportLibrary,
    [CHANNELS.importLibrary]: bridge.importLibrary,
    [CHANNELS.importOpened]: bridge.importOpened,
    [CHANNELS.download]: bridge.download,
    [CHANNELS.restoreBackup]: bridge.restoreBackup,
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, options: unknown) =>
      handler(event as unknown as IpcEventLike, options),
    );
  }
  // The preload's second argument: the dropped paths, which the page never holds
  ipcMain.handle(CHANNELS.importDropped, (event, options: unknown, dropped: unknown) =>
    bridge.importDropped(event as unknown as IpcEventLike, options, dropped),
  );
  for (const [name, call] of Object.entries(bridge.added)) {
    ipcMain.handle(addedChannel(name), (event, options: unknown, dropped: unknown) =>
      call(event as unknown as IpcEventLike, options, dropped),
    );
  }
  // Takes nothing from the page
  ipcMain.handle(CHANNELS.cancelTransfer, (event) =>
    bridge.cancelTransfer(event as unknown as IpcEventLike),
  );
  ipcMain.handle(CHANNELS.resumeTransfer, (event) =>
    bridge.resumeTransfer(event as unknown as IpcEventLike),
  );
  const dispose = () => {
    for (const channel of [
      ...Object.keys(handlers),
      CHANNELS.importDropped,
      ...Object.keys(bridge.added).map(addedChannel),
      CHANNELS.cancelTransfer,
      CHANNELS.resumeTransfer,
    ]) {
      ipcMain.removeHandler(channel);
    }
    return bridge.abortDownloads();
  };
  const { working, refuseOpened, pageGone } = bridge;
  return { working, refuseOpened, pageGone, dispose };
}

/**
 * The tray icon a closed window waits behind while work runs. `icons`: `branding.iconDirectory`; `template`: macOS's own
 * (`branding.trayTemplateFile`).
 */
export function nativeTray(icons: string, template: string): MakeTray {
  const icon = () => {
    if (process.platform === 'darwin') return nativeImage.createFromPath(template);
    const image = nativeImage.createFromPath(iconFile(icons, 16));
    image.addRepresentation({ scaleFactor: 2, buffer: readFileSync(iconFile(icons, 32)) });
    return image;
  };
  return (actions) => {
    const tray = new Tray(icon());
    tray.setToolTip(`${APP_NAME} is still working`);
    tray.setContextMenu(Menu.buildFromTemplate(trayMenu(actions)));
    tray.on('click', () => actions.open());
    return { destroy: () => tray.destroy() };
  };
}
