// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** What electron-builder is asked for, as the tests read it. */
import { createRequire } from 'node:module';

export const builder = createRequire(__filename)(
  '../../electron-builder.cjs',
) as typeof import('../../electron-builder.cjs');
