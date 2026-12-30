// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Keeps a test run's windows out of the way of whoever is at the computer: they are the app's own, drawn and driven as
 * ever, but see-through, and clicks pass them. `SMOKE_SHOW=1` shows them. Import it first.
 */
import { app } from 'electron';

if (!process.env.SMOKE_SHOW) {
  // A window nobody can see is not to be slowed down
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.on('browser-window-created', (_event, window) => {
    window.setOpacity(0);
    window.setIgnoreMouseEvents(true);
  });
  void app.whenReady().then(() => app.dock?.hide());
}
