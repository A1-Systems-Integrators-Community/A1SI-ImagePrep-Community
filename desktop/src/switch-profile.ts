// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Whether the open profile may be left. Never during an import, export, download or restore: the app would end under it.
 * Queued work is only put off (the engine puts them back on its queue), so the person says.
 */
export interface Leaving {
  working(): boolean;
  /** Null: an engine that is there and doesn't answer, so perhaps because it works. */
  queued(): Promise<boolean | null>;
}

export interface SwitchDialogs {
  /** An import or the like runs: nothing to choose. */
  busy(): Promise<void>;
  /** Jobs would stop until this profile is opened again. */
  leaveJobs(): Promise<boolean>;
}

export async function maySwitch(shell: Leaving, dialogs: SwitchDialogs): Promise<boolean> {
  if (!shell.working() && (await shell.queued()) !== false && !(await dialogs.leaveJobs())) {
    return false;
  }
  // Asked last: one may have started while the dialog was open
  if (!shell.working()) return true;
  await dialogs.busy();
  return false;
}
