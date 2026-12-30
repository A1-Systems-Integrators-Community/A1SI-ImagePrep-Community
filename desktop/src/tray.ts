// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Closing the window quits, unless work is running: then the window hides behind a tray icon (Open, Quit) and the app
 * quits when the work ends. Quit, from anywhere, quits at once. Pure: `shell.ts` wires it to the window.
 */
export interface TrayActions {
  open(): void;
  quit(): void;
}

export interface TrayIcon {
  destroy(): void;
}

export type MakeTray = (actions: TrayActions) => TrayIcon;

export interface TrayDeps {
  /** Work this process does: an import or export, a download, a restore. */
  working(): boolean;
  /** The engine's queue; null when it doesn't answer. */
  queued(): Promise<boolean | null>;
  /** Whether there is an engine to ask. */
  ready(): boolean;
  /**
   * Whether the window is back, by whatever route: Open, a second start, the Dock. Asked,
   * never awaited as an event: macOS doesn't reliably send `show`.
   */
  shown(): boolean;
  hide(): void;
  open(): void;
  quit(): void;
  icon: MakeTray;
  everyMs?: number;
}

export const POLL_MS = 2000;
/** Idle answers in a row before quitting: one can fall between a job and the one it queues. */
const IDLE_ROUNDS = 2;

export function createTrayWait(deps: TrayDeps) {
  const everyMs = deps.everyMs ?? POLL_MS;
  let quitting = false;
  let deciding = false;
  let tray: TrayIcon | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Each wait has a number: an answer that arrives after it ended is dropped
  let wait = 0;
  let idle = 0;

  const busy = async (): Promise<boolean | null> => (deps.working() ? true : deps.queued());

  const leave = (): void => {
    wait += 1;
    clearTimeout(timer);
    tray?.destroy();
    tray = null;
  };

  const later = (mine: number): void => {
    timer = setTimeout(() => void poll(mine), everyMs);
  };

  async function poll(mine: number): Promise<void> {
    const state = await busy();
    if (mine !== wait) return;
    // Back on screen: there is nothing to wait in the tray for, and nothing may quit under the person
    if (deps.shown()) return leave();
    // An engine that can't be asked may be restarting with the work still queued: keep waiting
    idle = state === false ? idle + 1 : 0;
    if (idle >= IDLE_ROUNDS) deps.quit();
    else later(mine);
  }

  async function decide(): Promise<void> {
    deciding = true;
    const mine = wait;
    const state = await busy();
    deciding = false;
    if (mine !== wait) return;
    // With no engine there is nothing to wait for: what was queued runs at the next start. One that is there but
    // too busy to answer is waited for.
    if (state === false || (state === null && !deps.ready())) return deps.quit();
    const open = () => {
      leave();
      deps.open();
    };
    // The icon first: a window hidden with no icon would be lost
    tray = deps.icon({ open, quit: () => deps.quit() });
    deps.hide();
    idle = 0;
    later(wait);
  }

  return {
    /** The window's `close`. */
    closing(event: { preventDefault(): void }): void {
      if (quitting) return;
      event.preventDefault();
      if (deciding) return;
      // Closed again before the last wait saw it come back
      leave();
      void decide();
    },
    /** Whether the window is hidden behind the icon. */
    waiting: (): boolean => tray !== null,
    /** The app is quitting: the window may close. */
    quitting(): void {
      quitting = true;
      leave();
    },
  };
}
