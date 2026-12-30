// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Every entry under a folder, folders first: a leaf module, so a module's packaging hooks can use it without importing
// the tools that import them.
import fs from 'node:fs';
import path from 'node:path';

export function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield { full, entry };
      yield* walk(full);
    } else yield { full, entry };
  }
}
