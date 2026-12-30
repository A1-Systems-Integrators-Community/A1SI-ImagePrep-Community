// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The types of jest-dom's matchers for Vitest 5, which reads custom matchers from `vitest.Matchers`
// (`R` the assertion's return, `T` the received value) and no longer from `jest.Matchers`.
// jest-dom 8's own `@testing-library/jest-dom/vitest` augments `Assertion<R, T>`; this declaration
// stays, beside test-setup's `expect.extend`.
import 'vitest';
import type { expect } from 'vitest';
import type { TestingLibraryMatchers } from '@testing-library/jest-dom/matchers';

declare module 'vitest' {
  /** What vite.config.ts hands to test-setup.ts. */
  interface ProvidedContext {
    findWithin: number;
  }
  // An augmentation adds members by extending, so the body stays empty; `T` must be declared to
  // match Vitest's own declaration even though these matchers don't use it.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type, @typescript-eslint/no-unused-vars
  interface Matchers<R, T> extends TestingLibraryMatchers<typeof expect.stringContaining, R> {}
}
