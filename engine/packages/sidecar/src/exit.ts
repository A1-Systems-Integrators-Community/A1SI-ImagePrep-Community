// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The sidecar's exit codes: the shell's handling depends on them. */
export const EXIT = {
  /** Stopped as asked (stdin ended, SIGTERM, SIGINT). */
  stopped: 0,
  /** A part died (the listener, a stop that took too long, an unexpected error). */
  died: 1,
  /** The handshake was refused (too long, not JSON, wrong fields, bad tokens). */
  handshake: 2,
  /** The profile's secrets are missing or malformed. */
  secrets: 3,
  /** Another sidecar already uses the data folder. */
  inUse: 4,
  /** The data folder, or the one all profiles share, is not private (owner only) or not a folder. */
  dataDir: 5,
  /** The database is damaged, unreadable to SQLite, or gone (missing or empty) while there are backups. */
  databaseDamaged: 6,
  /** A newer version of the app wrote the database; it is left as it is. */
  databaseNewer: 7,
  /** The database has to be upgraded and no backup could be taken first. */
  backupFailed: 8,
  /** `--restore`: the file named is not a sound backup of this app. */
  restoreRefused: 9,
  /** A migration's statements failed; the database is as it was. */
  migrationFailed: 10,
  /** Bad arguments. */
  usage: 64,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];
