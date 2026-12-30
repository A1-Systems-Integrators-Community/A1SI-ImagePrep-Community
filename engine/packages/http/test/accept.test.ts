// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `acceptsJson`: what a JSON-only API can answer (the 406 of `surface.test.ts`).
import { describe, expect, it } from 'vitest';
import { acceptsJson } from '../src/app.js';

describe('acceptsJson', () => {
  it.each([
    [undefined, true],
    ['', true],
    ['*/*', true],
    ['application/*', true],
    ['application/json', true],
    ['Application/JSON; q=0.5', true],
    ['application/json, text/plain, */*', true],
    ['text/html', false],
    ['text/html,application/xhtml+xml', false],
    ['image/png', false],
    ['garbage', false],
  ])('%s -> %s', (accept, expected) => {
    expect(acceptsJson(accept)).toBe(expected);
  });
});
