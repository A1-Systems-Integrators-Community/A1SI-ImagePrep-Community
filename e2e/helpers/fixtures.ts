// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The suite's `test`: Playwright's, with the launch token added to the page's API requests (helpers/launch.ts) and the
 * shell's bridge in the page (helpers/shell.ts).
 * Every spec imports `test` and `expect` from here. A context made with `browser.newContext()` has neither, like a
 * plain browser; give it a token with `addLaunchToken`.
 *
 * Tracing is refused: a trace records every request's headers, the token included, in a file that outlives the run.
 * Screenshots and recordings show the page only.
 */
import { test as base } from '@playwright/test';
import { addLaunchToken } from './launch';
import { addShell } from './shell';

export const test = base.extend({
  context: async ({ context, trace }, use, testInfo) => {
    const mode = typeof trace === 'string' ? trace : trace.mode;
    if (mode !== 'off') {
      throw new Error('Tracing would write the launch token into trace.zip: run without --trace.');
    }
    await addLaunchToken(context);
    await addShell(context, testInfo.outputPath('shell'));
    await use(context);
  },
});

export {
  expect,
  type Download,
  type Locator,
  type Page,
  type Request,
  type Response,
  type Route,
} from '@playwright/test';
