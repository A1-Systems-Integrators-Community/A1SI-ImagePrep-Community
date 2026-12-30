// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The shell's connection to a module: a folder beside this file with a `module.ts`, compiled in when it is on disk
 * (`tools/modules.mjs` writes `modules.generated.ts`, which `main.ts` alone imports); nothing is loaded at run time. This
 * interface is the whole of it, and every part is optional.
 *
 * The shell's rules hold for each part: the page names a thing and never a path or
 * an address, main checks the sender before anything else, builds every route itself, and no token reaches the page.
 */
import type { FileAsk } from './bridge/handlers';
import type { CallLimit, MainResponse } from './bridge/main-call';
import type { CallContext } from './bridge/validate';

export interface ShellModule {
  /** Calls of the bridge, by the name each has on the page's `imageprepShell`. */
  calls?: Readonly<Record<string, AddedCall>>;
  /** Kinds of download. */
  downloads?: Readonly<Record<string, AddedDownload>>;
  /** Pages in the View menu, after Images: a label, and the command the page gets. */
  views?: readonly { label: string; command: string }[];
  /** What stops when a profile with work queued is left, in the question about it ("jobs"). */
  queuedWork?: string;
}

/**
 * A call of the bridge. It runs alone, like an import, and only for the app's own page; it is over in a moment, so it shows no
 * progress and takes no Cancel. What the page sent is checked by the call.
 */
export interface AddedCall {
  /** It takes what was just dropped on the window: the preload sends the paths beside the page's options. */
  dropped?: boolean;
  run(tools: CallTools, options: unknown, dropped: unknown): Promise<AddedResult>;
}

/** Counts, names and codes for the page: never a path, a token or a message of the engine's. */
export interface AddedResult {
  kind: string;
  [field: string]: unknown;
}

export interface CallTools {
  /** A native dialog for one file; null when it is closed. */
  pickFile(ask: FileAsk): Promise<string | null>;
  /** Asks before a network location is looked at. */
  confirmNetwork(location: string): Promise<boolean>;
  /** A POST with the main token; what it answers instead when the engine is gone is an error to pass on. */
  send(
    context: CallContext,
    route: string,
    body: unknown,
    limit?: CallLimit,
  ): Promise<MainResponse | { kind: 'error'; code: string }>;
}

export interface AddedDownload {
  /** The fields the page sends beside `kind` and `id`, all of them text. */
  fields: readonly string[];
  /** The API path, built here as the app's own are; null refuses the fields. The id is checked already. */
  route(id: string, fields: Readonly<Record<string, string>>): string | null;
  /** The name the save dialog offers when the engine gives none. */
  name: string;
}

/** The name of a call as the page and the preload know it. */
const CALL_NAME = /^[a-z][A-Za-z]{2,40}$/;
const COMMAND_NAME = /^[a-z][a-z-]{2,40}$/;

/** The channel of an added call; `preload.ts` repeats it (a unit test compares them). */
export const addedChannel = (name: string): string => `imageprep:added:${name}`;

/**
 * What the preload is told of the module as the window is made (`webPreferences.additionalArguments`): a sandboxed preload
 * is one file and can't import it. Names alone, and none when there is nothing.
 */
export function preloadArguments(module: ShellModule): string[] {
  const calls = Object.entries(module.calls ?? {});
  const names = [...calls.map(([name]) => name)];
  const commands = (module.views ?? []).map(({ command }) => command);
  if (!names.every((name) => CALL_NAME.test(name)) || !commands.every((c) => COMMAND_NAME.test(c)))
    throw new Error('a call or command has a name the preload would not take');
  const list = (key: string, values: string[]) =>
    values.length > 0 ? [`--imageprep-${key}=${values.join(',')}`] : [];
  return [
    ...list('calls', names),
    ...list(
      'drops',
      calls.filter(([, call]) => call.dropped).map(([name]) => name),
    ),
    ...list('commands', commands),
  ];
}
