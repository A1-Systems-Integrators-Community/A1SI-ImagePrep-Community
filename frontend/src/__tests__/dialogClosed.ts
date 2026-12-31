// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';

/**
 * Wait until a dialog has closed and the page behind it can be used again. An open dialog marks the rest of the page
 * `aria-hidden`. One that is removed while it is still open (`{x && <Dialog open>}`) leaves the DOM first, and MUI takes
 * the mark off just after, in an effect: in between, no role query finds anything in the page, so "no dialog" alone is
 * too early to look for one of its controls.
 */
export function dialogClosed(): Promise<void> {
  return waitFor(() => {
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('body > [aria-hidden="true"]')).toBeNull();
  });
}
