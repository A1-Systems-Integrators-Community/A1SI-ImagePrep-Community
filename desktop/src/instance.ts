// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * One app per user data folder. A second start ends at once and brings the running window forward. It hands over the one
 * thing it was started for, a library file (`opened.ts`); its command line and its folder are not read.
 */
export interface Raisable {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

export interface InstanceApp {
  requestSingleInstanceLock(handedOver: Record<string, unknown>): boolean;
  on(
    event: 'second-instance',
    listener: (event: unknown, argv: string[], folder: string, handedOver: unknown) => void,
  ): unknown;
}

export function raise(window: Raisable | undefined): void {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** A window that waits in the tray comes back; one on screen is left where it is. */
export function revealHidden(window: Raisable & { isVisible(): boolean }): void {
  if (!window.isDestroyed() && !window.isVisible()) raise(window);
}

/** The same dialogs, each bringing a hidden window back first: what is asked over a hidden window isn't seen. */
export function revealingFirst<T extends object>(
  window: Raisable & { isVisible(): boolean },
  dialogs: T,
): T {
  return Object.fromEntries(
    Object.entries(dialogs).map(([name, ask]: [string, (...args: unknown[]) => unknown]) => [
      name,
      (...args: unknown[]) => {
        revealHidden(window);
        return ask(...args);
      },
    ]),
  ) as T;
}

export interface Instance {
  /** What a second start brings forward. */
  window(): Raisable | undefined;
  /** The file this start was given, for the copy that runs. */
  open: string | null;
  /** What another start handed over: anything at all, so whoever takes it checks it again. */
  heard(open: unknown): void;
}

/** False when another copy holds the lock, and this one must end. */
export function holdSingleInstance(app: InstanceApp, { window, open, heard }: Instance): boolean {
  if (!app.requestSingleInstanceLock(open === null ? {} : { open })) return false;
  app.on('second-instance', (_event, _argv, _folder, handedOver) => {
    raise(window());
    if (typeof handedOver === 'object' && handedOver !== null && Object.hasOwn(handedOver, 'open'))
      heard((handedOver as { open: unknown }).open);
  });
  return true;
}
