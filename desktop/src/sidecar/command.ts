// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** How the sidecar is started: an absolute interpreter (the pinned Node, `--disable-sigusr1`) and an environment built from a short list. */
import path from 'node:path';

export interface SidecarCommand {
  executable: string;
  args: readonly string[];
}

/**
 * The engine's sidecar: the pinned Node on the bundled entry. No `NODE_*` variable passes (`sidecarEnv`), and
 * `--disable-sigusr1` (Node 22.14 and later) turns off the signal that starts the inspector: another process of this user
 * cannot open a debugger on the sidecar, which holds the launch token and the profile's secrets.
 */
export function nodeSidecar(
  node: string,
  script: string,
  args: readonly string[] = [],
): SidecarCommand {
  if (!path.isAbsolute(node) || !path.isAbsolute(script)) {
    throw new Error('the sidecar interpreter and script must be absolute paths');
  }
  return { executable: node, args: ['--disable-sigusr1', script, ...args] };
}

/**
 * The folder the sidecar works in: its interpreter's, whatever the app was started from. A double click on Windows starts
 * the app in the file's own folder, where Windows also looks for a library it does not find elsewhere.
 */
export const sidecarFolder = (command: SidecarCommand): string => path.dirname(command.executable);

/**
 * What the sidecar may inherit: where the user's files, temporary files and keychain are, and the locale. No `PATH`,
 * proxy, loader or `NODE_*` variable of the user's shell reaches it.
 *
 * Windows differs: libuv adds some variables to any environment that lacks them, `PATH` among them (also
 * `HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `SYSTEMDRIVE`, `USERDOMAIN`, `USERNAME`). So a `PATH` of the system
 * folders is set there, which keeps the user's own out.
 */
const INHERITED = [
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TMPDIR',
  'XDG_DATA_HOME',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'SYSTEMROOT',
  'WINDIR',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
];

export function sidecarEnv(
  from: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(from)) {
    // Windows names are case-insensitive (`SystemRoot`).
    if (value !== undefined && INHERITED.includes(name.toUpperCase())) env[name] = value;
  }
  if (platform === 'win32') {
    const root =
      Object.entries(env).find(([name]) => name.toUpperCase() === 'SYSTEMROOT')?.[1] ??
      'C:\\Windows';
    env.PATH = `${root}\\System32;${root}`;
    // How many connections to its pipe may wait to be taken (Node's `net`; 4 unless told): a page of thumbnails asks at once
    env.NODE_PENDING_PIPE_INSTANCES = '64';
  }
  return env;
}
