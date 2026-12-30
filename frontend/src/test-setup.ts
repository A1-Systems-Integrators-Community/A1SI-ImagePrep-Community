// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { expect } from 'vitest';
import * as matchers from '@testing-library/jest-dom/matchers';
import { configure } from '@testing-library/react';
import { limit } from '../../engine/test/machine.mjs';

// jest-dom's DOM matchers (toBeInTheDocument, toHaveAttribute, …), registered on Vitest's expect.
// Their types are in src/test-matchers.d.ts: Vitest 5 reads custom matchers from `vitest.Matchers`
// only, no longer from `jest.Matchers`, which jest-dom's default entry declares.
expect.extend(matchers);

// How long `findBy…` and `waitFor` wait: the library's own second is too short on a slow computer that has other work.
configure({ asyncUtilTimeout: limit(3_000) });
