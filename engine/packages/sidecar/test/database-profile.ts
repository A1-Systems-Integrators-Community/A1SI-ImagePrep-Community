// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A profile with a database and a backup, and `main` on the composed app as the bundle runs it.
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { migrate, openDatabase } from '@imageprep/db';
import { takeBackup } from '@imageprep/storage';
import { main, type ProcessLike } from '../src/cli.js';
import { composeApp, type AppFactory } from '../src/index.js';
import { BUILD_MIGRATIONS } from '../src/migrations.js';
import { handshakeLine, isReady, tempDir, until } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

/** A profile with a database, one organization named `original`, and a backup of it. `migrations`: what made it (default: all
 *  there are). */
export async function profile(migrations = BUILD_MIGRATIONS) {
  const dataDir = tempDir();
  const databasePath = path.join(dataDir, 'imageprep.sqlite3');
  const db = await openDatabase({ path: databasePath });
  migrate(db, migrations);
  await db
    .insertInto('accounts_organization')
    .values({
      name: 'original',
      slug: 'original',
      is_active: 1,
      created_at: '2026-01-01 00:00:00.000000',
    })
    .execute();
  await db.destroy();
  const backup = await takeBackup({ databasePath, dataDir });
  return { dataDir, databasePath, backup, name: path.basename(backup) };
}

/** Makes `file` look as an earlier baseline left it, which had every table and column in one migration. */
export const asBefore = (file: string) =>
  change(
    file,
    `pragma journal_mode = delete; delete from schema_migrations;
     insert into schema_migrations values ('0001_baseline', 'then')`,
  );

export function change(databasePath: string, sql: string) {
  const h = new DatabaseSync(databasePath);
  h.exec(sql);
  h.close();
}

export const orgName = (databasePath: string) => {
  const h = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return (h.prepare('select name from accounts_organization').get() as { name: string }).name;
  } finally {
    h.close();
  }
};

/** Runs `main` as the bundle does and answers its exit code; a start that reaches `READY` is stopped. */
export async function runMain(argv: string[], line: string, createApp: AppFactory = composeApp) {
  const stdin = new PassThrough();
  const exits: number[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const proc = Object.assign(new EventEmitter(), {
    argv: ['node', 'sidecar.mjs', ...argv],
    env: {},
    stdin,
    exit: (code: number) => void exits.push(code),
  }) as unknown as ProcessLike;
  const done = main(
    proc,
    createApp,
    { stdout: (t) => out.push(t), stderr: (t) => err.push(t) },
    { ...console },
  );
  stdin.write(line);
  await until(() => isReady(out) || exits.length > 0, limit(15_000));
  if (isReady(out)) stdin.end();
  await done;
  const steps = out.map((line) => /"step":"(\w+)"/.exec(line)?.[1]).filter(Boolean);
  return { code: exits.at(-1), ready: isReady(out), steps, log: err.join('') };
}

export const start = (dataDir: string, handshake: Record<string, unknown> = {}) =>
  runMain(['--data-dir', dataDir], handshakeLine(handshake));
export const restore = (dataDir: string, name: unknown) =>
  runMain(['--data-dir', dataDir, '--restore'], `${JSON.stringify({ backup: name })}\n`);
