// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The desktop shell's bridge in a Chromium page: `window.imageprepShell`, answered by **the shell's own code**
 * (`desktop/src/bridge/handlers.ts`) in Playwright's process. Only its edges are stood in for: a test names what the
 * person would have picked (`choose`), a native dialog that asks is answered yes, and a download lands in the
 * test's own folder. It talks to the engine as main does, with the launch token and the main token, which never enter
 * the page. The preload, the native dialogs and the IPC checks are the shell's smoke tests'.
 */
import { expect, type BrowserContext, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBridge, type Dialogs } from '../../desktop/src/bridge/handlers';
import type { ShellModule } from '../../desktop/src/modules';
import { launchToken, mainToken } from './launch';
import { loadModule } from './suite-module';
import { engineSocket } from './relay';
import { STACK } from './stack';

/** The shell's module (`desktop/src/modules.ts`), as the app is built with it. */
const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'desktop', 'src');
const { shellModule = {} } = await loadModule<{ shellModule: ShellModule }>(SHELL, 'module.ts');

/** What the next native dialog, or the next drop, gives. */
interface Picks {
  files: string[];
  folder: string | null;
  /** For a dialog that asks for one file. */
  file: string | null;
  dropped: string[];
}

interface ShellState {
  picks: Picks;
  /** Where downloads go; made when the first one comes. */
  saveFolder: string;
  /** Files saved, oldest first. */
  saved: string[];
}

const states = new WeakMap<BrowserContext, ShellState>();

function stateOf(page: Page): ShellState {
  const state = states.get(page.context());
  if (!state) throw new Error('[shell] This context has no shell: use the suite’s `page`');
  return state;
}

/** The bridge's calls that take one argument from the page. */
const CALLS = [
  'importImages',
  'importFolder',
  'exportLibrary',
  'importLibrary',
  'download',
  'restoreBackup',
] as const;
const DROPS = ['importDropped'] as const;
const PLAIN = ['cancelTransfer', 'resumeTransfer'] as const;
const ADDED = Object.keys(shellModule.calls ?? {});

/** Gives every page of the context the shell's bridge. */
export async function addShell(context: BrowserContext, saveFolder: string): Promise<void> {
  const state: ShellState = {
    picks: { files: [], folder: null, file: null, dropped: [] },
    saveFolder,
    saved: [],
  };
  states.set(context, state);

  const once = <K extends keyof Picks>(key: K, empty: Picks[K]): Picks[K] => {
    const given = state.picks[key];
    state.picks[key] = empty;
    return given;
  };
  const dialogs: Dialogs = {
    pickImages: async () => once('files', []),
    pickFolder: async () => once('folder', null),
    pickFile: async () => once('file', null),
    confirmDrop: async () => true,
    pickExportTarget: async () => null,
    pickLibraryFile: async () => null,
    confirmLibrary: async () => false,
    openFailed: async () => {},
    pickSaveTarget: async (suggested) => {
      // A folder each, so that two downloads of one name don't meet
      const folder = path.join(state.saveFolder, `download-${state.saved.length + 1}`);
      fs.mkdirSync(folder, { recursive: true });
      const target = path.join(folder, suggested);
      state.saved.push(target);
      return target;
    },
    pickBackup: async () => null,
    confirmRestore: async () => false,
    restoreDone: async () => {},
    engineFailed: async () => 'quit',
    pageFailed: async () => 'quit',
    pageStuck: async () => 'wait',
  };
  const folder = path.join(saveFolder, 'app');
  fs.mkdirSync(folder, { recursive: true });
  const engine = { socketPath: await engineSocket(), launchToken: launchToken(), mainToken: mainToken() };
  const bridge = createBridge({
    allowedOrigins: [new URL(STACK.frontendUrl).origin],
    windowId: () => 1,
    session: () => engine,
    ready: async () => engine,
    dialogs,
    dataDir: folder,
    appFolder: folder,
    restart: () => {},
    module: shellModule,
    progress: (progress) => {
      for (const page of context.pages()) {
        page
          .evaluate((value) => {
            const hear = (window as unknown as { __hearProgress?: (v: unknown) => void }).__hearProgress;
            hear?.(value);
          }, progress)
          .catch(() => {}); // a page that is loading or gone
      }
    },
  });

  await context.exposeBinding('__shell', (source, name: string, options: unknown) => {
    // The sender as Electron would show it: the page's main frame, at its address
    const frame = { url: source.frame.url() };
    const mainFrame = source.frame === source.page.mainFrame() ? frame : {};
    const event = { sender: { id: 1, mainFrame }, senderFrame: frame };
    const call = CALLS.find((each) => each === name);
    if (call) return bridge[call](event, options);
    const drop = DROPS.find((each) => each === name);
    if (drop) return bridge[drop](event, options, once('dropped', []));
    const plain = PLAIN.find((each) => each === name);
    if (plain) return bridge[plain](event);
    const added = ADDED.includes(name) ? bridge.added[name] : undefined;
    if (added) {
      return added(event, options, shellModule.calls?.[name]?.dropped ? once('dropped', []) : undefined);
    }
    throw new Error(`[shell] No call ${name}`);
  });
  await context.addInitScript(
    (names) => {
      const host = window as unknown as Record<string, unknown> & {
        __shell(name: string, options?: unknown): Promise<unknown>;
      };
      const shell: Record<string, unknown> = {};
      for (const name of names) shell[name] = (options?: unknown) => host.__shell(name, options);
      const listeners = new Set<(value: unknown) => void>();
      host.__hearProgress = (value: unknown) => listeners.forEach((hear) => hear(value));
      shell.onTransferProgress = (hear: (value: unknown) => void) => {
        listeners.add(hear);
        return () => listeners.delete(hear);
      };
      host.imageprepShell = shell;
    },
    [...CALLS, ...DROPS, ...PLAIN, ...ADDED],
  );
}

/** What the person picks in the next native dialog. */
export function choose(page: Page, picks: Partial<Omit<Picks, 'dropped'>>): void {
  Object.assign(stateOf(page).picks, picks);
}

/** Drags `paths` over the window; `drop` drops them on the element under the middle of the window. */
export async function dragFiles(page: Page, paths: string[]): Promise<{ drop(): Promise<void>; leave(): Promise<void> }> {
  const fire = (type: string) =>
    page.evaluate(
      ({ type: kind, names }) => {
        const transfer = new DataTransfer();
        for (const name of names) transfer.items.add(new File(['x'], name));
        const target = document.elementFromPoint(innerWidth / 2, innerHeight / 2) ?? document.body;
        const event = new DragEvent(kind, { dataTransfer: transfer, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
      },
      { type, names: paths.map((file) => path.basename(file)) },
    );
  await fire('dragenter');
  return {
    leave: () => fire('dragleave'),
    drop: async () => {
      stateOf(page).picks.dropped = paths;
      await fire('dragover');
      await fire('drop');
    },
  };
}

export interface Saved {
  name: string;
  bytes: Buffer;
}

/** Does what starts a download and returns the file, once it is whole at its place. */
export async function savedBy(page: Page, start: () => Promise<unknown>): Promise<Saved> {
  const state = stateOf(page);
  const before = state.saved.length;
  await start();
  await expect
    .poll(() => state.saved.length > before && fs.existsSync(state.saved[before]!), {
      message: 'the download is saved',
      timeout: 30_000,
    })
    .toBe(true);
  const file = state.saved[before]!;
  return { name: path.basename(file), bytes: fs.readFileSync(file) };
}
