// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** What the crash dialog says about a sidecar that gave up. The exit codes are the sidecar's (`engine/packages/sidecar/src/cli.ts`). */
const REASONS: Record<number, string> = {
  3: 'The profile’s keys could not be read.',
  4: 'This library is in use: ImagePrep may still be closing, or another copy of it is open. Wait a moment, or close the other one, then try again.',
  5: 'The data folder is not private to your account.',
  6: 'The library’s database is damaged or missing, so it was not opened. A restored backup replaces it; a damaged file is kept.',
  7: 'The library’s database was written by a newer version of ImagePrep. It was left as it is. Install that version again, or restore an older backup.',
  8: 'The database has to be upgraded, but no backup could be made first. Nothing was changed. Free some disk space, then try again.',
  10: 'The library’s database could not be upgraded and was left as it was. Try again, or restore a backup.',
};

/** The starts a restore can get out of: the database itself is why (never keys, a second copy or the folder's mode). */
export function offersRestore(exitCode: number | null): boolean {
  return exitCode === 6 || exitCode === 7 || exitCode === 10;
}

/** Exit codes that another try right away cannot change: no restart, straight to the dialog. (4 has waited already.) */
export function isFinal(exitCode: number | null): boolean {
  return offersRestore(exitCode) || exitCode === 4 || exitCode === 8;
}

/** Why a restore with the engine stopped did not happen. */
export function restoreFailure(exitCode: number | null, ran: boolean): string {
  if (!ran) return 'That is not one of this library’s backups.';
  if (exitCode === 9) return 'That is not a sound backup of this library.';
  if (exitCode === 7) return 'That backup is from a newer version of ImagePrep.';
  if (exitCode === 4) return 'Another copy of ImagePrep is using this library. Close it first.';
  return 'The restore did not work. Your library was not replaced.';
}

export function crashMessage(exitCode: number | null): string {
  const reason = exitCode === null ? undefined : REASONS[exitCode];
  return reason ?? 'It stopped and could not be started again.';
}
