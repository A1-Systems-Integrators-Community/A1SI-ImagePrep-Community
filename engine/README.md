# The engine (`engine/`)

The backend of the app, the only one: its package graph is `graph.json`.

## The contract (`packages/contract`)

Maintained by hand; the recorded traces (`conformance/traces/`) say what `openapi.json` cannot.

| File           | Layer | What                                                                                                      |
| -------------- | ----- | --------------------------------------------------------------------------------------------------------- |
| `openapi.json` | L1    | The API's schema. The frontend's types are generated from it (`npm --prefix frontend run contract:check`) |
| `errors.json`  | L3    | Every `{detail, code}` the API sends: code, statuses, extra fields                                        |

`npm run contract:generate` turns `errors.json` into `src/generated/errors.ts`; a test fails if it differs from a fresh
run. `openapi.json` does not type every route. The bodies the engine reads with zod are written by hand in
`src/routes.ts`, and the recorded traces hold them.

## The database (`packages/db`)

Kysely on `node:sqlite`: WAL, `synchronous=NORMAL`, foreign keys on (checked at open), a 20 s busy timeout, one
connection per process, every transaction `BEGIN IMMEDIATE`. The baseline (`src/migrations/baseline.ts`) is 16 tables (`auth_user` holds the one account's user and its password hash), forward-only, in `schema_migrations`.

`node:sqlite` is synchronous: a statement that waits on another process's write lock (up to the 20 s busy timeout)
blocks this process's event loop, `/health/` and the sidecar's shutdown watchdog included. Keep write transactions
short and decode, hash and do file work outside them. A query on `db` inside a `tx()` callback throws instead of
waiting for its own transaction; use the `trx` it is given. The database file is created `0600`, WAL is asserted at
open (a filesystem that refuses it fails the start) and `trusted_schema` is off.

**The node:sqlite gate** : `npm run db:gate -- --seconds 300 --workers 2` writes and reads one file from
two processes with the real `QueuedTask` table; any "database is locked" fails it. `--mode DEFERRED` is the negative
control and must fail. `CI Engine`'s job `sqlite-gate` runs it when dispatched by hand, for `gate_seconds` (300 by default).

| OS                        | Node    | Run                | Result                                                                                                            |
| ------------------------- | ------- | ------------------ | ----------------------------------------------------------------------------------------------------------------- |
| macOS (arm64), 2026-12-09 | 24.24.0 | 300 s, 2 processes | **34,063 jobs, 0 locked**, 0 other errors; write p50 0.15 ms, p99 1.7 ms, max 23 ms; read p99 36 ms; integrity ok |
| Linux, Windows            | 24.24.0 | CI, 60 s           | **0 locked** on both, twice, 2026-12-14                                                                           |
