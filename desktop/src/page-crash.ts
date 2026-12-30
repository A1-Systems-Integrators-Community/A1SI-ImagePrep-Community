// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The page's process can die (a crash, or the OS taking its memory), which leaves the window blank with nothing to
 * press. Main says so and offers to load it again. The engine is another process: its work goes on.
 */
export interface PageCrashDeps {
  /** Which of the two the person chose. */
  ask(): Promise<'reload' | 'quit'>;
  reload(): void;
  quit(): void;
  /** False once the window is gone (the app is quitting): nothing to say. */
  alive(): boolean;
  log(line: string): void;
}

/** The handler of `render-process-gone`. One dialog at a time; no reload without the person, so a crash can't loop. */
export function onPageGone(deps: PageCrashDeps): (reason: string) => Promise<void> {
  let asking = false;
  return async (reason) => {
    if (reason === 'clean-exit' || asking || !deps.alive()) return;
    asking = true;
    deps.log(`[shell] page process gone: ${reason}`);
    let choice: 'reload' | 'quit';
    try {
      choice = await deps.ask();
    } finally {
      asking = false;
    }
    if (!deps.alive()) return;
    if (choice === 'reload') deps.reload();
    else deps.quit();
  };
}

export interface PageStuckDeps {
  /** Which of the two the person chose. `answered` closes the dialog: the page is back by itself. */
  ask(answered: AbortSignal): Promise<'wait' | 'reload'>;
  /** Ends the page's process and loads the page again. */
  reload(): void;
  alive(): boolean;
  log(line: string): void;
  /** How long "Wait" waits before it is asked again. */
  againMs?: number;
}

/**
 * The handlers of the window's `unresponsive` and `responsive`. A page that hangs takes no click, so main asks: a window
 * that can only be killed from outside is what the system would offer.
 */
export function onPageStuck(deps: PageStuckDeps): { stuck(): Promise<void>; answers(): void } {
  let now: AbortController | null = null;
  const answers = () => {
    now?.abort();
    now = null;
  };
  return {
    answers,
    async stuck() {
      if (now || !deps.alive()) return;
      const mine = new AbortController();
      now = mine;
      deps.log('[shell] the page does not answer');
      for (;;) {
        const choice = await deps.ask(mine.signal);
        if (mine.signal.aborted || !deps.alive()) return;
        if (choice === 'reload') {
          answers();
          deps.reload();
          return;
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, deps.againMs ?? 30_000);
          mine.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          });
        });
        if (mine.signal.aborted || !deps.alive()) return;
      }
    },
  };
}
