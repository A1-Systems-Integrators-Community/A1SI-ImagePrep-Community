// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Database backups: SQLite's online backup into `<data dir>/backups/`, the last
// three kept. The sidecar takes one at start, before `migrate`; the sidecar's hourly timer takes one when the newest
// is 23 hours old (`takeIfDue`). A copy counts, and pushes an older one out, only once it passes `integrity_check`: the
// online backup copies a damaged page without complaint. `restoreBackup` puts one back (the caller holds
// `library.lock`). Backups are 0600 in a 0700 folder. Nothing here logs or throws a path.
import { chmodSync, constants } from 'node:fs';
import {
  copyFile as copyBytes,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  stat,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import {
  appliedMigrations,
  hasUnknownMigration,
  isDamagedDatabase,
  isSound,
  migrate,
  openDatabase,
  toDbDate,
  type Db,
  type Migration,
} from '@imageprep/db';

export const BACKUP_KEEP = 3;
export const BACKUP_KEEP_BEFORE_RESTORE = 3;
export const BACKUP_BEFORE_RESTORE = 'before-restore-';
export const BACKUP_PREFIX = 'imageprep-';
export const BACKUP_SUFFIX = '.sqlite3';
/** A damaged database that a restore replaced, kept as its plain files. Nothing prunes or restores these. */
export const BACKUP_DAMAGED = 'damaged-';
/** A start within an hour of the last backup adds none: restarts must not push the days out. */
export const BACKUP_START_MIN_AGE_S = 3600;
export const BACKUP_DAILY_MIN_AGE_S = 23 * 3600;

/** Why a backup is refused before anything is touched, or `failed` once the database is closed (`RestoreFailed`). */
export type RestoreCode = 'not_a_file' | 'newer' | 'unsound' | 'failed';

export class RestoreError extends Error {
  readonly code: RestoreCode;
  constructor(code: RestoreCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'RestoreError';
    this.code = code;
  }
}

/** A restore that failed after the open database was closed. The original database file is untouched; `reopened`
 *  is a fresh handle on it, or null. The caller restarts the app (see `restoreBackup`). */
export class RestoreFailed extends RestoreError {
  readonly reopened: Db | null;
  constructor(reopened: Db | null, cause: unknown) {
    super('failed', 'the restore failed; the database was not replaced', { cause });
    this.name = 'RestoreFailed';
    this.reopened = reopened;
  }
}

/** A copy of the database that is not sound: it was not renamed into place and nothing was pruned. */
export class BackupUnsound extends Error {
  constructor() {
    super('the copy of the database is not sound');
    this.name = 'BackupUnsound';
  }
}

export const backupsDir = (dataDir: string) => path.join(dataDir, 'backups');

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** The backups, oldest first (the names sort by time). */
export async function existingBackups(folder: string): Promise<string[]> {
  try {
    const names = (await readdir(folder, { withFileTypes: true }))
      .filter(
        (e) => e.isFile() && e.name.startsWith(BACKUP_PREFIX) && e.name.endsWith(BACKUP_SUFFIX),
      )
      .map((e) => e.name)
      .sort();
    return names.map((n) => path.join(folder, n));
  } catch {
    return [];
  }
}

/** Whether the folder holds anything a restore could put back: a backup or a copy kept before a restore. Only a
 *  folder that is not there is empty; one that cannot be read is thrown, as it may hold backups. */
export async function hasRestorable(folder: string): Promise<boolean> {
  const names = await readdir(folder).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [] as string[];
    throw error;
  });
  return names.some(
    (n) =>
      n.endsWith(BACKUP_SUFFIX) &&
      (n.startsWith(BACKUP_PREFIX) || n.startsWith(BACKUP_BEFORE_RESTORE)),
  );
}

export async function newestAgeSeconds(folder: string, now = Date.now()): Promise<number | null> {
  const found = await existingBackups(folder);
  if (found.length === 0) return null;
  return (now - (await stat(found[found.length - 1]!)).mtimeMs) / 1000;
}

function readOnly(file: string): DatabaseSync {
  return new DatabaseSync(file, { readOnly: true, timeout: 30_000 });
}

/** The migration ids of the database at `file` (null without the table); undefined when it cannot be read. */
function schemaOf(file: string): string[] | null | undefined {
  try {
    return appliedMigrations(file);
  } catch {
    return undefined;
  }
}

/** Puts a copy into rollback-journal mode, so that reading it later leaves no `-wal` or `-shm` beside it. */
function settle(file: string): void {
  const h = new DatabaseSync(file);
  try {
    h.exec('pragma trusted_schema = off; pragma journal_mode = delete');
  } finally {
    h.close();
  }
}

/** The files SQLite keeps beside a database. An old one must never stay beside a new database. */
const SIDE_SUFFIXES = ['-wal', '-shm', '-journal'];

async function removeSides(file: string): Promise<void> {
  for (const suffix of SIDE_SUFFIXES) {
    await unlink(file + suffix).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    });
  }
}

async function copyFrom(source: DatabaseSync, target: string): Promise<void> {
  const handle = await open(target, 'wx', 0o600);
  await handle.close();
  try {
    await sqliteBackup(source, target);
    if (process.platform !== 'win32') chmodSync(target, 0o600);
  } catch (e) {
    await unlink(target).catch(() => undefined);
    throw e;
  }
}

async function copyFile(source: string, target: string): Promise<void> {
  const src = readOnly(source);
  try {
    await copyFrom(src, target);
  } finally {
    src.close();
  }
}

async function prune(folder: string): Promise<void> {
  for (const old of (await existingBackups(folder)).slice(0, -BACKUP_KEEP)) {
    await unlink(old).catch(() => undefined);
  }
  const names = await readdir(folder).catch(() => [] as string[]);
  for (const n of names) {
    if (n.startsWith(`.${BACKUP_PREFIX}`) && n.includes(`${BACKUP_SUFFIX}.part`)) {
      await unlink(path.join(folder, n)).catch(() => undefined);
    }
  }
  const before = names
    .filter((n) => n.startsWith(BACKUP_BEFORE_RESTORE) && n.endsWith(BACKUP_SUFFIX))
    .sort();
  for (const old of before.slice(0, -BACKUP_KEEP_BEFORE_RESTORE)) {
    await unlink(path.join(folder, old)).catch(() => undefined);
  }
}

async function takeFrom(
  open_: () => Promise<(target: string) => Promise<void>>,
  dataDir: string,
  now: Date,
): Promise<string> {
  const folder = backupsDir(dataDir);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const name = `${BACKUP_PREFIX}${stamp(now)}${BACKUP_SUFFIX}`;
  const target = path.join(folder, name);
  const part = path.join(folder, `.${name}.part`);
  await unlink(part).catch(() => undefined);
  try {
    await removeSides(part);
    await (
      await open_()
    )(part);
    await checkCopy(part);
    await rename(part, target);
  } catch (e) {
    await unlink(part).catch(() => undefined);
    await removeSides(part).catch(() => undefined);
    throw e;
  }
  await prune(folder);
  return target;
}

/** Settles a fresh copy and refuses it (`BackupUnsound`) unless it is sound. */
async function checkCopy(copy: string): Promise<void> {
  try {
    settle(copy);
  } catch (error) {
    if (isDamagedDatabase(error)) throw new BackupUnsound();
    throw error;
  }
  if (!(await isSound(copy, 'integrity_check'))) throw new BackupUnsound();
}

/** A copy step that reads the database through its own read-only connection: it sees the last committed state (a WAL
 *  snapshot), never a page of a transaction another connection has open. */
function fromFile(databasePath: string): () => Promise<(target: string) => Promise<void>> {
  return async () => {
    const src = readOnly(databasePath);
    return async (target) => {
      try {
        await copyFrom(src, target);
      } finally {
        src.close();
      }
    };
  };
}

/** Backs up the database at `databasePath` now, while the app has it open: from a separate read-only connection, so an
 *  open transaction on the app's connection cannot leak uncommitted pages into the copy. */
export async function takeBackup(options: {
  databasePath: string;
  dataDir: string;
  now?: Date;
}): Promise<string> {
  return takeFrom(fromFile(options.databasePath), options.dataDir, options.now ?? new Date());
}

/** Nothing was written to the database since `backup` was taken. */
async function unchangedSince(databasePath: string, backup: string): Promise<boolean> {
  const taken = (await stat(backup)).mtimeMs;
  for (const file of [databasePath, `${databasePath}-wal`]) {
    const found = await stat(file).catch(() => null);
    if (found && found.size > 0 && found.mtimeMs >= taken) return false;
  }
  return true;
}

/** The start's backup, before `migrate`: none when there is no database yet, or when the newest backup is at the
 *  database's own schema and either is under an hour old, or (with a migration to run) nothing has been written since it:
 *  a start that fails to migrate and is tried again must not push the older copies out. */
export async function takeAtStart(options: {
  databasePath: string;
  dataDir: string;
  /** Every migration, the modules' too: with a part of them a sound database reads as a newer version's. */
  migrations: readonly Migration[];
  now?: Date;
}): Promise<string | null> {
  const { migrations } = options;
  const size = await stat(options.databasePath).then(
    (s) => (s.isFile() ? s.size : 0),
    () => 0,
  );
  if (size === 0) return null;
  const folder = backupsDir(options.dataDir);
  const now = options.now ?? new Date();
  const newest = (await existingBackups(folder)).at(-1);
  if (newest !== undefined) {
    const current = schemaOf(options.databasePath);
    if (current !== undefined && JSON.stringify(current) === JSON.stringify(schemaOf(newest))) {
      const pending = migrations.some((m) => !current?.includes(m.id));
      const age = (now.getTime() - (await stat(newest)).mtimeMs) / 1000;
      const fresh = pending
        ? await unchangedSince(options.databasePath, newest)
        : age < BACKUP_START_MIN_AGE_S;
      if (fresh) return null;
    }
  }
  return takeFrom(fromFile(options.databasePath), options.dataDir, now);
}

/** The daily backup: taken when none exists or the newest is at least 23 hours old. */
export async function takeIfDue(options: {
  databasePath: string;
  dataDir: string;
  now?: Date;
}): Promise<string | null> {
  const now = options.now ?? new Date();
  const age = await newestAgeSeconds(backupsDir(options.dataDir), now.getTime());
  if (age !== null && age < BACKUP_DAILY_MIN_AGE_S) return null;
  return takeBackup({ ...options, now });
}

/** Refuses (`RestoreError`) a backup that is not a regular file, not a sound database of this app or from a newer
 *  version (any migration this code does not know). It only reads it: the restore command asks before it stops
 *  anything. */
export async function checkBackup(backup: string, migrations: readonly Migration[]): Promise<void> {
  const info = await lstat(backup).catch(() => null);
  if (!info || !info.isFile())
    throw new RestoreError('not_a_file', 'the backup is not a regular file');
  const applied = schemaOf(backup);
  if (applied && hasUnknownMigration(applied, migrations))
    throw new RestoreError('newer', 'the backup is from a newer version of the app');
  let sound = false;
  try {
    sound = applied !== null && applied !== undefined && (await isSound(backup, 'integrity_check'));
  } catch {
    // busy or unreadable: refused below
  }
  if (!sound) throw new RestoreError('unsound', 'the backup is not a sound database of this app');
}

/** Replaces the database with `backup`. The replaced one is kept as `before-restore-<time>.sqlite3` in the backups
 *  folder; one that is damaged is kept as its plain files (`damaged-<time>.sqlite3`, `-wal`, `-shm`), which nothing
 *  prunes. The copy that takes its place is opened and migrated first, so success means a database this code can open.
 *  What was soft-deleted in it gets its 30 days anew: the backup's dates would let the next purge delete the files.
 *
 *  - A backup that is not a regular file or not a sound database of this app, or one from a newer version, is a
 *    `RestoreError` before anything is closed or moved: `db` still works.
 *  - Any failure after `db` is closed (the before-restore copy, the copy to the temporary name, a taken temporary
 *    name, the rename) is a `RestoreFailed`: the original file is untouched, and `reopened` is a fresh handle on it
 *    (null when no `db` was given or it cannot be opened).
 *  - On success `db` stays closed. The restored database has no session (`accounts_localsession` is emptied): the
 *    password and recovery code are the backup's, so a sign-in is asked for again.
 *
 *  **The restore command (the sidecar's `restore.ts`) stops the backup timer first** (`composeApp`'s hourly
 *  `takeIfDue`: its reader holds a snapshot the checkpoint cannot pass, which fails the restore), **then calls this,
 *  and the shell restarts the app after it returns AND after it throws `RestoreFailed`:** every service holds the closed `db`, so
 *  `reopened` only lets the command read the database (or close it) before the restart; it never goes back into the
 *  running app. */
export async function restoreBackup(options: {
  backup: string;
  databasePath: string;
  dataDir: string;
  /** Every migration, the modules' too: with a part of them a sound database reads as a newer version's. */
  migrations: readonly Migration[];
  now?: Date;
  /** The open database being replaced, when there is one in this process: it is closed before the files move. */
  db?: Db;
  /** Tests: the rename that puts the restored file in place. */
  fsOps?: { rename?: (from: string, to: string) => Promise<void> };
  /** How long the checkpoint waits for other connections (default 30 s; tests shorten it). */
  busyTimeoutMs?: number;
  /** Tests: how the original is reopened after a failure (default `openDatabase`). */
  reopen?: (options: { path: string }) => Promise<Db>;
}): Promise<void> {
  const { backup, databasePath, dataDir } = options;
  await checkBackup(backup, options.migrations);
  // The connection must be closed before the files move: a live handle would keep writing to the replaced file.
  const closed = options.db !== undefined;
  await options.db?.destroy();
  const doRename = options.fsOps?.rename ?? rename;
  const part = `${databasePath}.restore`;
  try {
    const folder = backupsDir(dataDir);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const now = options.now ?? new Date();
    await keepReplaced(databasePath, folder, now, options.busyTimeoutMs ?? 30_000);
    await unlink(part).catch(() => undefined);
    try {
      // Side files of an interrupted restore go first (SQLite drops one beside an empty file; this does not rely on it).
      await removeSides(part);
      await copyFile(backup, part);
      await stage(part, now, options.migrations);
      await removeSides(databasePath);
      await doRename(part, databasePath);
    } catch (e) {
      await unlink(part).catch(() => undefined);
      await removeSides(part).catch(() => undefined);
      throw e;
    }
    // Only now: the oldest `before-restore-` copy may be the very backup that was just restored.
    await prune(backupsDir(dataDir)).catch(() => undefined);
  } catch (cause) {
    // Nothing moved: the original file is still at `databasePath`. Hand the caller an open handle on it (or null
    // when it cannot be opened); the restore command restarts the app either way.
    let reopened: Db | null = null;
    if (closed)
      reopened = await (options.reopen ?? openDatabase)({ path: databasePath }).catch(() => null);
    throw new RestoreFailed(reopened, cause);
  }
}

const sizeOf = (file: string) =>
  stat(file).then(
    (s) => (s.isFile() ? s.size : 0),
    () => 0,
  );

/** Keeps the database that is about to be replaced. A sound one is folded and copied as `before-restore-*`. A damaged
 *  one is first copied byte for byte, WAL included, before SQLite may write to it; it is still refused while another
 *  connection holds it. */
async function keepReplaced(
  databasePath: string,
  folder: string,
  now: Date,
  busyTimeoutMs: number,
): Promise<void> {
  const size = await sizeOf(databasePath);
  if (size === 0) {
    if ((await sizeOf(`${databasePath}-wal`)) > 0) await setAside(databasePath, folder, now);
    return;
  }
  if (await isSound(databasePath, 'integrity_check')) {
    // Fold the WAL into the file first, so removing `-wal` below can never drop a committed page, even when the
    // rename then fails and the original stays.
    checkpoint(databasePath, busyTimeoutMs);
    const copy = path.join(folder, `${BACKUP_BEFORE_RESTORE}${stamp(now)}${BACKUP_SUFFIX}`);
    await copyFile(databasePath, copy);
    settle(copy);
    return;
  }
  await setAside(databasePath, folder, now);
  try {
    checkpoint(databasePath, busyTimeoutMs);
  } catch (error) {
    if (!isDamagedDatabase(error)) throw error;
  }
}

async function setAside(databasePath: string, folder: string, now: Date): Promise<void> {
  const kept = path.join(folder, `${BACKUP_DAMAGED}${stamp(now)}${BACKUP_SUFFIX}`);
  for (const suffix of ['', ...SIDE_SUFFIXES]) {
    try {
      await copyBytes(databasePath + suffix, kept + suffix, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (process.platform !== 'win32') chmodSync(kept + suffix, 0o600);
    const handle = await open(kept + suffix, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
}

/** Makes the staged copy what the app will open: migrated to this code's schema, signed out, and what was soft-deleted
 *  dated `now`. */
async function stage(part: string, now: Date, migrations: readonly Migration[]): Promise<void> {
  const db = await openDatabase({ path: part });
  try {
    migrate(db, migrations);
  } finally {
    await db.destroy();
  }
  const h = new DatabaseSync(part);
  try {
    // Sessions ended since the backup was taken; one must not come back with it.
    h.exec('pragma trusted_schema = off; pragma secure_delete = on; pragma journal_mode = delete');
    h.exec('delete from accounts_localsession');
    const deletable = h
      .prepare(
        "select m.name from sqlite_master m join pragma_table_info(m.name) c on c.name = 'deleted_at' where m.type = 'table'",
      )
      .all() as { name: string }[];
    for (const { name } of deletable) {
      h.prepare(`update "${name}" set deleted_at = ? where is_deleted = 1`).run(toDbDate(now));
    }
  } finally {
    h.close();
  }
}

/** Folds the whole WAL into the database file, or throws. `wal_checkpoint` reports a reader holding an older snapshot
 *  as a row (`busy` 1, fewer frames checkpointed than logged), not as an error: removing `-wal` after that would drop
 *  committed pages. `-1` in both counts means the database is not in WAL mode: nothing to fold. */
function checkpoint(databasePath: string, timeoutMs: number): void {
  const h = new DatabaseSync(databasePath, { timeout: timeoutMs });
  try {
    const row = h.prepare('pragma wal_checkpoint(TRUNCATE)').get() as
      { busy: number; log: number; checkpointed: number } | undefined;
    const notWal = row?.log === -1 && row.checkpointed === -1;
    if (!row || (!notWal && !(row.busy === 0 && row.log === row.checkpointed))) {
      throw new Error('the WAL could not be checkpointed (another connection holds it)');
    }
  } finally {
    h.close();
  }
}
