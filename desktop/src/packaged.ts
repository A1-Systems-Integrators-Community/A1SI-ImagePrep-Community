// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Where a packaged app keeps what it runs: beside the app, in its resources folder, never read from the
 * environment. `electron-builder.json`'s `extraResources` puts them there:
 *
 *   <resources>/engine/node/node[.exe]     the pinned Node
 *   <resources>/engine/dist/sidecar.mjs    the engine bundle (workers, assets, model beside it)
 *   <resources>/engine/node_modules/       sharp and onnxruntime-node, as real files
 *   <resources>/ui/                        the built frontend, served at `app://imageprep/`
 *
 * A profile's data (database, library, backups, `profile-secrets.bin`) is `<userData>/data`, or a folder of
 * `<userData>/profiles`; `<userData>/shared` is every profile's (`profiles.ts`).
 */
import path from 'node:path';
import { nodeSidecar, type SidecarCommand } from './sidecar/command';

export interface PackagedPaths {
  uiRoot: string;
  dataDir: string;
  command: SidecarCommand;
}

export function packagedPaths(
  resources: string,
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
  join: (...parts: string[]) => string = path.join,
): PackagedPaths {
  const node = join(resources, 'engine', 'node', platform === 'win32' ? 'node.exe' : 'node');
  return {
    uiRoot: join(resources, 'ui'),
    dataDir,
    command: nodeSidecar(node, join(resources, 'engine', 'dist', 'sidecar.mjs'), [
      '--data-dir',
      dataDir,
    ]),
  };
}
