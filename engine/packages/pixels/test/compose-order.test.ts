// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// compose_pipeline against the recorded order: for one option at a time (and some combinations) the ordered step
// names and categories in engine/conformance/compose/order.json (frozen data) equal the engine's.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { composePipeline, type Options } from '../src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../conformance');
const data = JSON.parse(readFileSync(path.join(root, 'compose', 'order.json'), 'utf8')) as {
  steps: string[];
  cases: { id: string; options: Options; steps: { name: string; category: string }[] }[];
};

describe('compose_pipeline equals the recorded order', () => {
  it('has a recorded order for every step name', () => {
    expect(data.steps.length).toBeGreaterThan(50);
    const seen = new Set(data.cases.flatMap((c) => c.steps.map((s) => s.name)));
    expect([...seen].sort()).toEqual(data.steps);
  });

  it.each(data.cases.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    const built = composePipeline(c.options).map((s) => ({ name: s.name, category: s.category }));
    expect(built).toEqual(c.steps);
  });
});
