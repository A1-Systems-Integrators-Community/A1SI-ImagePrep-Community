// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { renewSession } from '@/api/client';
import {
  friendlyCode,
  getShell,
  shellContext,
  type DownloadRequest,
  type ShellResult,
} from '@/utils/desktopShell';
import { ShellDownloadError } from '@/utils/downloadError';

export { ShellDownloadError };

/**
 * Saves a download: the shell's main process streams it to the file the person chooses, so nothing is held in memory. A
 * cancelled save dialog is not an error.
 */
export async function saveDownload(request: DownloadRequest | null): Promise<void> {
  const shell = getShell();
  if (!shell || !request) throw new ShellDownloadError(friendlyCode('refused'));
  const send = async (): Promise<ShellResult> => {
    const context = shellContext();
    if (!context) throw new ShellDownloadError(friendlyCode('session_expired'));
    return shell.download({ ...context, ...request });
  };
  let result = await send();
  // The bridge's call does not pass the API client, so an ended session is renewed here.
  if (result.kind === 'error' && result.status === 401 && (await renewSession())) {
    result = await send();
  }
  if (result.kind === 'error') {
    if (result.status === 401) throw new ShellDownloadError(friendlyCode('session_expired'));
    throw new ShellDownloadError(
      result.status === 404 ? 'There is nothing to download.' : friendlyCode(result.code),
    );
  }
}
