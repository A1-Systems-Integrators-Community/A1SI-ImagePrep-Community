// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The modules' generated files, written for the tree under test before any test imports the sidecar.
// @ts-expect-error plain JavaScript tooling, no declarations
import { write } from '../tools/modules.mjs';

export default function setup(): void {
  write();
}
