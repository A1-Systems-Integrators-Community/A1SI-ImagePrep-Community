// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A module made up for the tests of the composition: one of everything a module may bring (`HostModule`). "Boards" are rows of
// its own, drawn by a task on a queue of its own; a "sketch" is a kind of file; `stamp` is a processing option. Its
// pens are kept in the folder all profiles share, made once.
import { toDbDate } from '@imageprep/db';
import { requireOrg, requireSession } from '@imageprep/http';
import { newId } from '@imageprep/library-api';
import type { HostEnv, HostModule } from '@imageprep/modules';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sql } from 'kysely';

/** What each composed app handed the module, in order. */
export const opened: HostEnv[] = [];

export const boards: HostModule = {
  id: 'boards',
  migrations: [
    {
      id: 'boards_0001_tables',
      sql: `
create table boards_board (
  id char(32) not null primary key,
  name varchar(50) not null,
  file varchar(500) not null,
  is_deleted bool not null default 0,
  deleted_at datetime null,
  organization_id bigint not null references accounts_organization (id) deferrable initially deferred
);`,
    },
    {
      id: 'boards_0002_stamp',
      sql: 'alter table processing_processingpreset add column stamp bool not null default 0;',
    },
  ],
  queues: [{ name: 'boards', slots: 1, memoryBytes: 512 * 2 ** 20 }],
  open(env) {
    opened.push(env);
    const pens = path.join(env.installDir, 'pens.json');
    if (!existsSync(pens)) writeFileSync(pens, JSON.stringify(['black', 'red']));
    return {
      tasks(jobs) {
        jobs.defineTask<[string, string], string>(
          { name: 'boards.draw', queue: 'boards' },
          async ([name, organization]) => {
            const id = newId();
            const file = `${organization}/boards/${id}`;
            await env.files.put(file, Buffer.from(name));
            await sql`insert into boards_board (id, name, file, organization_id)
              values (${id}, ${name}, ${file}, ${Number(organization)})`.execute(env.db);
            return id;
          },
        );
      },
      routes(app, ctx) {
        const preHandler = [requireSession(ctx.deps), requireOrg(ctx.deps)];
        const url = '/api/v1/boards/';
        app.get(url, { preHandler }, async (request) => {
          const rows = await sql<{ name: string }>`select name from boards_board
            where organization_id = ${request.org!.id} and is_deleted = 0 order by name`.execute(
            ctx.deps.db,
          );
          return rows.rows.map((row) => row.name);
        });
        app.post(url, { preHandler }, async (request, reply) => {
          const { name } = request.body as { name: string };
          await ctx.jobs.enqueue('boards.draw', [name, String(request.org!.id)]);
          return reply.code(202).send({ queued: true });
        });
        // deletes them all, 40 days ago, and asks for the purge the queue runs once a day
        app.delete(url, { preHandler }, async (_request, reply) => {
          const then = new Date(ctx.deps.clock.now().getTime() - 40 * 24 * 3600_000);
          await sql`update boards_board set is_deleted = 1, deleted_at = ${toDbDate(then)}`.execute(
            ctx.deps.db,
          );
          await ctx.jobs.enqueue('images.purge_deleted_images', []);
          return reply.code(204).send();
        });
      },
      options: {
        fields: [
          {
            name: 'stamp',
            preset: { kind: { type: 'bool' } },
            job: { kind: { type: 'bool' }, default: () => false },
            default: false,
            column: 'boolean',
            listed: true,
          },
        ],
      },
      systemPresets: [{ name: 'Stamped', stamp: 1 }],
      library: {
        kinds: [
          {
            extensions: new Set(['.skt']),
            contentType: 'image/x-sketch',
            maxFileSize: 4000,
            matches: (_name, head) => Buffer.from(head).toString('latin1', 0, 4) === 'SKT1',
            mismatch: 'sketch_mismatch',
            notScored: 'A sketch has no score.',
            notShown: { code: 'sketch_original', detail: 'A sketch is not shown.' },
          },
        ],
        imageFields: { is_sketch: (image) => image.file.endsWith('.skt') },
        deletable: [
          {
            table: 'boards_board',
            name: 'boards',
            filesOf: () => Promise.resolve([]),
            release: () => Promise.resolve({}),
          },
        ],
      },
    };
  },
};

/** The boards in a database file, whatever has it open. */
export function boardsIn(databasePath: string): string[] {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db
      .prepare('select name from boards_board order by name')
      .all()
      .map((row) => String(row.name));
  } finally {
    db.close();
  }
}
