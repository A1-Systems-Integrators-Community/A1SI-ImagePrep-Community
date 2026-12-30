// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// ONNX Runtime's builds send usage data to their maker unless ORT_DISABLE_TELEMETRY says no. The worker host sets it
// (`procs/src/host.ts`; its test pins the value). An update that renames the switch would turn the sending on again
// without an error, so this looks for the name in the library itself.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const folder = path.join(
  path.dirname(createRequire(import.meta.url).resolve('onnxruntime-node/package.json')),
  'bin/napi-v6',
  process.platform,
  process.arch,
);

describe('ONNX Runtime usage data', () => {
  it('still has the switch the workers set', () => {
    const libraries = readdirSync(folder).filter((name) => /^(lib)?onnxruntime\./.test(name));
    expect(libraries.length).toBeGreaterThan(0);
    for (const name of libraries)
      expect(readFileSync(path.join(folder, name)).includes('ORT_DISABLE_TELEMETRY'), name).toBe(
        true,
      );
  });

  it('is off in the tests, some of which load the library themselves', () => {
    expect(process.env['ORT_DISABLE_TELEMETRY']).toBe('1');
  });
});
