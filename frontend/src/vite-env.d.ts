// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/// <reference types="vite/client" />

/** Written in by `vite.config.ts` from the desktop shell's own files. */
interface ImportMetaEnv {
  /** The app's whole name, for a title. A sentence says "ImagePrep". */
  readonly APP_NAME: string;
  readonly APP_VERSION: string;
}
