// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Every migration: the engine's and the modules'. What opens, checks, backs up or restores the database takes this list: with
// a part of it, a database that has the rest would read as a newer version's.
import { withMigrations } from '@imageprep/db';
import { HOST_MODULES } from './modules.host.generated.js';

export const BUILD_MIGRATIONS = withMigrations(HOST_MODULES.flatMap((m) => m.migrations ?? []));
