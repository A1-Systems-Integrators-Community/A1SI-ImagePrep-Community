// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Dev mode only (`make desktop-dev`): the UI from the Vite dev server, and the engine's sidecar from the
 * checkout (the bundle on the pinned Node). This folder is left out of packaged builds (electron-builder.cjs), and `main.ts` loads it only when the
 * app is not packaged.
 *
 * The page calls `/api/` on the dev server's own origin, and the shell answers those itself, as a package does on
 * `app://`: the dev server serves the UI and nothing else, and never hears of the engine or its token.
 */
import path from 'node:path';
import { DEV_DATA_FOLDER } from '../branding';
import { nodeSidecar, type SidecarCommand } from '../sidecar/command';
import type { Location } from '../policy/url';

// The address, not `localhost`: that name is ::1 first on some systems, where the dev server doesn't listen. A port of its
// own: the E2E suite's stack has 3004, and an app opened beside a test run must not show that one's page.
export const DEV_UI_ORIGIN = 'http://127.0.0.1:3005';

export const DEV_NAVIGATION: readonly Location[] = [{ origin: DEV_UI_ORIGIN, pathPrefix: '/' }];

/** Everything the window may request in dev: the dev server and its hot-reload socket. */
export const DEV_REQUEST_ORIGINS: readonly string[] = [DEV_UI_ORIGIN, 'ws://127.0.0.1:3005'];

export interface DevPaths {
  dataDir: string;
  command: SidecarCommand;
}

/** The engine's bundle, built by `make engine-build`. */
export const ENGINE_SCRIPT = path.join('engine', 'dist', 'sidecar.mjs');

/**
 * The checkout's pinned Node (`make engine-node`) on the built bundle, its data under `.dev/`, in a folder of the app's name.
 */
export function devPaths(
  repo: string,
  platform: NodeJS.Platform = process.platform,
  dataDir: string = path.join(repo, '.dev', DEV_DATA_FOLDER),
): DevPaths {
  const node =
    platform === 'win32'
      ? path.join(repo, '.dev', 'node', 'node.exe')
      : path.join(repo, '.dev', 'node', 'bin', 'node');
  return {
    dataDir,
    command: nodeSidecar(node, path.join(repo, ENGINE_SCRIPT), ['--data-dir', dataDir]),
  };
}
