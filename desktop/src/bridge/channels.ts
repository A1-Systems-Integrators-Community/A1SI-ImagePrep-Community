// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The preload's one global and its IPC channels. `preload.ts` repeats them (a sandboxed preload can't import). A call
 * a module adds has a channel of its own too (`addedChannel` in `modules.ts`).
 */
export const BRIDGE_NAME = 'imageprepShell';
export const CHANNELS = {
  importImages: 'imageprep:import-images',
  importFolder: 'imageprep:import-folder',
  importDropped: 'imageprep:import-dropped',
  exportLibrary: 'imageprep:export-library',
  importLibrary: 'imageprep:import-library',
  importOpened: 'imageprep:import-opened',
  cancelTransfer: 'imageprep:cancel-transfer',
  resumeTransfer: 'imageprep:resume-transfer',
  download: 'imageprep:download',
  restoreBackup: 'imageprep:restore-backup',
  setTheme: 'imageprep:set-theme',
  popupMenu: 'imageprep:popup-menu',
  getAccent: 'imageprep:get-accent',
  engineState: 'imageprep:engine-state',
} as const;
