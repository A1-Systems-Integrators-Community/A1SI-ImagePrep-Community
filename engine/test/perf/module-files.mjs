// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { presentModules } from '../../tools/modules.mjs';

/** The modules' own `test/perf/<name>`, loaded: `{ file, exports }` of each that has one. */
export async function moduleFiles(name) {
  const files = presentModules()
    .map((m) => path.join(m.dir, 'test', 'perf', name))
    .filter((file) => existsSync(file));
  return Promise.all(
    files.map(async (file) => ({ file, exports: await import(pathToFileURL(file).href) })),
  );
}
