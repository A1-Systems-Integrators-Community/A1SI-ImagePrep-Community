// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * A mistake of our own in main: an error nobody caught. Electron's answer is a box with a stack trace, after which the app
 * goes on in a state nobody knows. Ours is to log it, say so once in plain words, and close as Quit does, the engine
 * first; the person may have the app opened again.
 */
export interface MistakeDeps {
  /** Asked once, and nothing else runs meanwhile: what main would do next can't be trusted. */
  ask(): 'again' | 'quit';
  again(): void;
  quit(): void;
  /** Ends the process there and then. The engine ends by itself once main is gone. */
  end(): void;
  log(line: string): void;
  /** How long closing may take, for the mistake may be in the way of that too: longer than the engine is given. */
  endAfterMs?: number;
}

const words = (error: unknown) =>
  error instanceof Error ? (error.stack ?? error.message) : String(error);

/** The handler of `uncaughtException`. */
export function onMistake(deps: MistakeDeps): (error: unknown) => void {
  let told = false;
  return (error) => {
    deps.log(`[shell] an error nobody caught: ${words(error)}`);
    if (told) return;
    told = true;
    try {
      const choice = deps.ask();
      setTimeout(() => deps.end(), deps.endAfterMs ?? 15_000);
      if (choice === 'again') deps.again();
      else deps.quit();
    } catch (failed) {
      deps.log(`[shell] and closing failed: ${words(failed)}`);
      deps.end();
    }
  };
}

/** The handler of `unhandledRejection`: one thing asked for did not happen, and the rest of the app is as it was. */
export const onLostPromise = (log: (line: string) => void) => (reason: unknown) =>
  log(`[shell] a failure nobody handled: ${words(reason)}`);
