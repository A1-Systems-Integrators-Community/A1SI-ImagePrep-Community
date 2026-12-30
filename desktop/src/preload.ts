// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The only code the page gets from the shell: functions that each ask main to open a native dialog, the import of what
 * the person just dropped on the window, Cancel for the import or export that is running, the window's appearance, menu button and accent colour, and listeners for the menu
 * bar and for how far an import or export has got. A path is never an argument or a result of the page's, and neither
 * token is here.
 * Sandboxed preloads can't import local files, so the names repeat `bridge/channels.ts`, `bridge/progress.ts`,
 * `sidecar/state.ts` and `commands.ts` (unit tests compare them). A module's own calls and commands come by name.
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';

// A drop's paths are read here, in the isolated world, from the person's own drop: the page can't make a trusted event,
// can't reach this listener and is never given a path. They are held for one call, briefly.
const DROP_HELD_MS = 10_000;
/** More than main takes, so that it can say there were too many. */
const MAX_DROPPED = 10_001;
let dropped: { paths: string[]; at: number } | null = null;
/** A drag that began in the page is the page's own content, not files from the person's disk. */
let fromPage = false;

interface PageEvent {
  isTrusted: boolean;
  dataTransfer?: { files: ArrayLike<Parameters<typeof webUtils.getPathForFile>[0]> } | null;
}
// The one thing the preload needs of the page's window (the DOM's types stay out of the main process's code)
declare const window: {
  addEventListener(type: string, listener: (event: PageEvent) => void, capture: boolean): void;
};

const trusted = (type: string, listener: (event: PageEvent) => void) =>
  window.addEventListener(type, (event) => event.isTrusted && listener(event), true);

trusted('dragstart', () => (fromPage = true));
trusted('dragend', () => (fromPage = false));
trusted('pointerdown', () => (fromPage = false));
// A drag the page cancelled as it started (its own cards do) ends with no `dragend`; a real one has no `pointerup`
trusted('pointerup', () => (fromPage = false));
trusted('drop', (event) => {
  dropped = null;
  if (fromPage) {
    fromPage = false;
    return;
  }
  const files = event.dataTransfer?.files;
  if (!files) return;
  // '' for one with no file on this computer: main counts it, so nothing is left out unsaid
  const paths = Array.from(files, (file) => webUtils.getPathForFile(file));
  if (paths.length > 0) dropped = { paths: paths.slice(0, MAX_DROPPED), at: Date.now() };
});

/** The last drop's paths, once. */
function takeDropped(): string[] {
  const held = dropped;
  dropped = null;
  return held && Date.now() - held.at < DROP_HELD_MS ? held.paths : [];
}

// What a module adds (`preloadArguments` in `modules.ts`): names from a list compiled into main, which hands them over as it
// makes the window. The page can't change them, and main checks every call whatever is asked for here.
declare const process: { argv: readonly string[] };
function addedNames(key: 'calls' | 'drops' | 'commands'): string[] {
  const start = `--imageprep-${key}=`;
  const given = process.argv.find((argument) => argument.startsWith(start));
  return given ? given.slice(start.length).split(',') : [];
}

const addedDrops = addedNames('drops');
/** A function a call, each on a channel of its own; one that takes a drop gets its paths beside the page's options. */
const addedCalls = Object.fromEntries(
  addedNames('calls').map((name) => [
    name,
    (options: unknown) =>
      ipcRenderer.invoke(
        `imageprep:added:${name}`,
        options,
        ...(addedDrops.includes(name) ? [takeDropped()] : []),
      ),
  ]),
);

// The menu bar's commands (`commands.ts`).
const COMMANDS: readonly string[] = [
  'import-images',
  'import-folder',
  'new-batch',
  'new-folder',
  'export-library',
  'import-library',
  'open-library',
  'restore-backup',
  'settings',
  'lock',
  'toggle-sidebar',
  'go-images',
  'go-batches',
  ...addedNames('commands'),
];

// The operations whose progress main tells (`bridge/progress.ts`).
const OPERATIONS: readonly string[] = [
  'import-images',
  'import-folder',
  'export-library',
  'import-library',
];

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** A new object of the three fields alone (null: nothing runs any more), or undefined for anything else. */
function progressOf(value: unknown) {
  if (value === null) return null;
  if (typeof value !== 'object') return undefined;
  const { operation, done, total } = value as Record<string, unknown>;
  if (typeof operation !== 'string' || !OPERATIONS.includes(operation)) return undefined;
  if (!isCount(done) || !(total === null || isCount(total))) return undefined;
  return { operation, done, total };
}

// What main says of the engine (`sidecar/state.ts`): words of a closed set, nothing else.
const ENGINE_STATUSES: readonly string[] = ['opening', 'ready', 'restarting', 'busy', 'stopped'];
const START_STEPS: readonly string[] = [
  'opening',
  'waiting',
  'checking',
  'backing_up',
  'upgrading',
];

function engineOf(value: unknown) {
  if (typeof value !== 'object' || value === null) return undefined;
  const { status, step } = value as Record<string, unknown>;
  if (typeof status !== 'string' || !ENGINE_STATUSES.includes(status)) return undefined;
  if (status !== 'opening') return { status };
  return typeof step === 'string' && START_STEPS.includes(step) ? { status, step } : undefined;
}

contextBridge.exposeInMainWorld('imageprepShell', {
  // First, so that none takes the place of one of the app's own
  ...addedCalls,
  importImages: (options: unknown) => ipcRenderer.invoke('imageprep:import-images', options),
  importFolder: (options: unknown) => ipcRenderer.invoke('imageprep:import-folder', options),
  // The paths travel beside the page's options, never merged into them
  importDropped: (options: unknown) =>
    ipcRenderer.invoke('imageprep:import-dropped', options, takeDropped()),
  exportLibrary: (options: unknown) => ipcRenderer.invoke('imageprep:export-library', options),
  importLibrary: (options: unknown) => ipcRenderer.invoke('imageprep:import-library', options),
  // A library file the system gave the app, if one waits: main asks the person, and the page never hears its name
  importOpened: (options: unknown) => ipcRenderer.invoke('imageprep:import-opened', options),
  // Stops the import or export that is running: main knows which, the page names nothing
  cancelTransfer: () => ipcRenderer.invoke('imageprep:cancel-transfer'),
  // What a page before this one was waiting for
  resumeTransfer: () => ipcRenderer.invoke('imageprep:resume-transfer'),
  download: (options: unknown) => ipcRenderer.invoke('imageprep:download', options),
  restoreBackup: (options: unknown) => ipcRenderer.invoke('imageprep:restore-backup', options),
  setTheme: (appearance: unknown) => ipcRenderer.invoke('imageprep:set-theme', appearance),
  popupMenu: () => ipcRenderer.invoke('imageprep:popup-menu'),
  getAccent: () => ipcRenderer.invoke('imageprep:get-accent'),
  // Where the engine stands: told at once, and again whenever that changes
  onEngineState: (listener: unknown) => {
    if (typeof listener !== 'function') return () => {};
    let told = false;
    const tell = (value: unknown) => {
      const state = engineOf(value);
      if (state) listener(state);
    };
    const hear = (_event: unknown, value: unknown) => {
      told = true;
      tell(value);
    };
    ipcRenderer.on('imageprep:engine', hear);
    // An answer that a change overtook is old
    void ipcRenderer.invoke('imageprep:engine-state').then((value: unknown) => {
      if (!told) tell(value);
    });
    return () => {
      told = true;
      ipcRenderer.removeListener('imageprep:engine', hear);
    };
  },
  // The page gets the command's name and nothing else: never the IPC event.
  onCommand: (listener: unknown) => {
    if (typeof listener !== 'function') return () => {};
    const hear = (_event: unknown, name: unknown) => {
      if (typeof name === 'string' && COMMANDS.includes(name)) listener(name);
    };
    ipcRenderer.on('imageprep:command', hear);
    return () => {
      ipcRenderer.removeListener('imageprep:command', hear);
    };
  },
  onTransferProgress: (listener: unknown) => {
    if (typeof listener !== 'function') return () => {};
    const hear = (_event: unknown, value: unknown) => {
      const progress = progressOf(value);
      if (progress !== undefined) listener(progress);
    };
    ipcRenderer.on('imageprep:transfer-progress', hear);
    return () => {
      ipcRenderer.removeListener('imageprep:transfer-progress', hear);
    };
  },
});
