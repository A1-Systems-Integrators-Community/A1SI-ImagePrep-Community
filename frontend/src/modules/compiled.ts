// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useProcessingStore } from '@/store/processing';
import { setPageModule, type PageModule } from './index';

// The module beside the page, compiled in: Vite turns the pattern into static imports when it builds, or into nothing
// where no folder has the file. `main.tsx` imports this before the app; only this seam's own test does too.
const found = Object.entries(
  import.meta.glob<{ pageModule: PageModule }>('../*/module.tsx', { eager: true }),
);
if (found.length > 1) {
  throw new Error(`The page takes one module: ${found.map(([file]) => file).join(', ')}`);
}
for (const [, { pageModule }] of found) {
  setPageModule(pageModule);
  // The store was made before it was set: start the options with its own
  useProcessingStore.getState().resetOptions();
}
