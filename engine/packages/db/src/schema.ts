// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What a database file says about itself, read before anything writes to it: which migrations it has, and whether SQLite
// can read it at all.
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';

/** The database has a migration this code does not know: a newer version of the app wrote it. */
export class SchemaTooNew extends Error {
  constructor() {
    super('the database is from a newer version of the app');
    this.name = 'SchemaTooNew';
  }
}

/** SQLite's `SQLITE_CORRUPT` (11) or `SQLITE_NOTADB` (26), extended codes included: the file itself is damaged. */
export function isDamagedDatabase(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === 'number' && ((code & 0xff) === 11 || (code & 0xff) === 26);
}

// Its own thread: SQLite reads the whole file in one call, which on a large library and a slow disk takes minutes. Here
// it would hold everything else for as long, the shell's question whether the engine still answers and the end of the
// shell itself included.
const CHECK = `
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
let handle;
try {
  handle = new DatabaseSync(workerData.file, { readOnly: true, timeout: 30_000 });
  handle.exec('pragma trusted_schema = off'); // a hostile schema's functions and triggers do not run
  const rows = handle.prepare('pragma ' + workerData.check).all();
  parentPort.postMessage({ sound: rows.length === 1 && rows[0][workerData.check] === 'ok' });
} catch (error) {
  parentPort.postMessage({ message: error.message, code: error.code, errcode: error.errcode });
} finally {
  handle?.close();
}`;

/**
 * Whether SQLite finds the database at `file` whole, read only: `quick_check` reads every page (damage in a table the
 * start never touches is found too), `integrity_check` compares the indexes as well. False for one it finds damaged or
 * cannot read as a database; any other failure (busy, no permission) is thrown.
 */
export async function isSound(
  file: string,
  check: 'quick_check' | 'integrity_check',
): Promise<boolean> {
  const answer = await new Promise<{ sound?: boolean; message?: string }>((resolve, reject) => {
    const thread = new Worker(CHECK, { eval: true, workerData: { file, check } });
    let said: { sound?: boolean; message?: string } | undefined;
    thread.once('message', (message: typeof said) => (said = message));
    thread.once('error', reject);
    // Not at the message: the thread closes its handle after it, and Windows does not rename a file that is still open
    thread.once('exit', () => {
      if (said) resolve(said);
      else reject(new Error('the database check ended without an answer'));
    });
  });
  if (answer.sound !== undefined) return answer.sound;
  if (isDamagedDatabase(answer)) return false;
  throw Object.assign(new Error(answer.message), answer);
}

/** The ids in `schema_migrations` of the database at `file`, in order; null when it has no such table. Read only: the
 *  file is not created, changed or put into WAL mode. Throws SQLite's error for a file it cannot read. */
export function appliedMigrations(file: string): string[] | null {
  const handle = new DatabaseSync(file, { readOnly: true, timeout: 30_000 });
  try {
    handle.exec('pragma trusted_schema = off'); // a hostile schema's functions and triggers do not run
    const table = handle
      .prepare("select 1 from sqlite_master where type = 'table' and name = 'schema_migrations'")
      .get();
    if (table === undefined) return null;
    const rows = handle.prepare('select id from schema_migrations order by id').all();
    return rows.map((row) => String(row.id));
  } finally {
    handle.close();
  }
}
