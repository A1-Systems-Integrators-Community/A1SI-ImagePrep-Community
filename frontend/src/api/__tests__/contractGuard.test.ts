// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UNTYPED } from './contractGuard.types';

// Vitest runs from `frontend/`.
const api = join(process.cwd(), 'src', 'api');
const read = (name: string) => readFileSync(join(api, name), 'utf8');
const guard = read('__tests__/contractGuard.types.ts');

const exported = (source: string) =>
  [...source.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]);
const checked = new Set([...guard.matchAll(/typeof api\.(\w+)/g)].map((m) => m[1]));

describe('the contract guard covers the API client', () => {
  const functions = [...exported(read('endpoints.ts')), ...exported(read('local.ts'))];

  it('finds the endpoint functions', () => {
    expect(functions.length).toBeGreaterThan(50);
  });

  it.each(functions)('%s is checked or listed in UNTYPED', (name) => {
    expect(checked.has(name) || name in UNTYPED).toBe(true);
  });

  it('lists no function twice, and none that does not exist', () => {
    for (const name of Object.keys(UNTYPED)) {
      expect(functions, name).toContain(name);
      expect(checked.has(name), `${name} is both checked and listed`).toBe(false);
    }
  });
});
