// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A Kysely dialect over `node:sqlite`: one connection per process, serialised, every transaction `BEGIN IMMEDIATE`.
//
// `DatabaseSync` is synchronous, so the connection lock (a mutex held from acquire to release) is what keeps one
// request's transaction from being joined by another request's statement while the first awaits something.
import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import {
  CompiledQuery,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type Kysely,
  type QueryResult,
  type TransactionSettings,
} from 'kysely';

export interface SqliteOptions {
  path: string;
  /** How long a statement waits for another process's write lock. */
  busyTimeoutMs: number;
  /** `IMMEDIATE` (the default and the only mode the gate allows) or `DEFERRED` (the gate's negative control). */
  transactionMode?: 'IMMEDIATE' | 'DEFERRED';
}

/** The open handle behind each Kysely instance, for what Kysely cannot do: `exec` of a script, PRAGMAs. */
const handles = new WeakMap<object, DatabaseSync>();
export const rawHandle = (db: Kysely<never>): DatabaseSync => {
  const handle = handles.get(db);
  if (!handle) throw new Error('not a database opened by openDatabase');
  return handle;
};
export const registerHandle = (db: object, handle: DatabaseSync): void => {
  handles.set(db, handle);
};

/** Set inside a `tx()` callback: a query on `db` (not on the `trx` it was given) made from there would wait for the
 *  mutex that transaction holds, and nothing would ever release it. Better a clear error than a hung app. */
export const inTransaction = new AsyncLocalStorage<true>();

class Mutex {
  private tail: Promise<void> = Promise.resolve();

  async lock(): Promise<() => void> {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const previous = this.tail;
    this.tail = previous.then(() => gate);
    await previous;
    return release;
  }
}

type Param = null | number | bigint | string | Uint8Array;

class Connection implements DatabaseConnection {
  constructor(private readonly db: DatabaseSync) {}

  executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
    const statement: StatementSync = this.db.prepare(compiled.sql);
    const params = compiled.parameters as Param[];
    if (statement.columns().length > 0) {
      return Promise.resolve({ rows: statement.all(...params) as R[] });
    }
    const { changes, lastInsertRowid } = statement.run(...params);
    return Promise.resolve({
      rows: [],
      numAffectedRows: BigInt(changes),
      insertId: BigInt(lastInsertRowid),
    });
  }

  // eslint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('node:sqlite does not stream');
  }
}

class Driver_ implements Driver {
  private db?: DatabaseSync;
  private connection?: Connection;
  private readonly mutex = new Mutex();
  private release?: () => void;

  constructor(
    private readonly options: SqliteOptions,
    private readonly onOpen: (db: DatabaseSync) => void,
  ) {}

  async init(): Promise<void> {
    this.db = new DatabaseSync(this.options.path, {
      timeout: this.options.busyTimeoutMs,
      enableForeignKeyConstraints: true,
    });
    this.onOpen(this.db);
    this.connection = new Connection(this.db);
  }

  async acquireConnection(): Promise<DatabaseConnection> {
    if (inTransaction.getStore()) {
      throw new Error(
        'a query on db inside tx(): use the trx the callback was given (db would wait for its own transaction)',
      );
    }
    this.release = await this.mutex.lock();
    return this.connection!;
  }

  async beginTransaction(
    connection: DatabaseConnection,
    _settings: TransactionSettings,
  ): Promise<void> {
    await connection.executeQuery(
      CompiledQuery.raw(`begin ${this.options.transactionMode ?? 'immediate'}`),
    );
  }

  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw('commit'));
  }

  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw('rollback'));
  }

  async releaseConnection(): Promise<void> {
    this.release?.();
  }

  async destroy(): Promise<void> {
    this.db?.close();
  }
}

/** Kysely's own single-connection mutex sits before the driver, where a re-entrant query cannot be refused; saying
 *  "multiple connections" turns it off, and this driver's own mutex (with the re-entry guard) serialises instead. */
class Adapter extends SqliteAdapter {
  override get supportsMultipleConnections(): boolean {
    return true;
  }
}

export function sqliteDialect(
  options: SqliteOptions,
  onOpen: (db: DatabaseSync) => void = () => undefined,
): Dialect {
  return {
    createAdapter: () => new Adapter(),
    createDriver: () => new Driver_(options, onOpen),
    createIntrospector: (db) => new SqliteIntrospector(db),
    createQueryCompiler: () => new SqliteQueryCompiler(),
  };
}
