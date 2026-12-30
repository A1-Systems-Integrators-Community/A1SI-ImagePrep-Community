// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renewSession } from '@/api/client';
import { useAuthStore } from '@/store/auth';
import { downloadErrorDetail } from '@/utils/apiError';
import type { ImageprepShell, ShellResult } from '@/utils/desktopShell';
import { saveDownload, ShellDownloadError } from '@/utils/download';
import { clearSessionToken, setSessionToken } from '@/utils/sessionToken';

vi.mock('@/api/client', () => ({ renewSession: vi.fn() }));

const download = vi.fn<ImageprepShell['download']>();
const context = { sessionToken: 's'.repeat(40), organizationId: 'org-1' };
const request = { kind: 'batch', id: 'b-1' } as const;
const answers = (...results: ShellResult[]) => {
  for (const result of results) download.mockResolvedValueOnce(result);
};

beforeEach(() => {
  vi.clearAllMocks();
  download.mockReset();
  window.imageprepShell = {
    importImages: vi.fn(),
    importFolder: vi.fn(),
    exportLibrary: vi.fn(),
    importLibrary: vi.fn(),
    restoreBackup: vi.fn(),
    download,
  };
  setSessionToken(context.sessionToken);
  useAuthStore.setState({ orgId: 'org-1' });
});
afterEach(() => {
  delete window.imageprepShell;
  clearSessionToken();
  useAuthStore.setState({ orgId: null });
});

describe('saveDownload', () => {
  it('refuses with no shell, or a link that names nothing', async () => {
    await expect(saveDownload(null)).rejects.toThrow(ShellDownloadError);
    delete window.imageprepShell;
    await expect(saveDownload(request)).rejects.toThrow(ShellDownloadError);
    expect(download).not.toHaveBeenCalled();
  });

  it('asks the shell by kind and id, and holds nothing in the page', async () => {
    answers({ kind: 'saved', bytes: 3 });
    await saveDownload(request);
    expect(download).toHaveBeenCalledWith({ ...context, ...request });
  });

  it('treats a cancelled dialog as done', async () => {
    answers({ kind: 'cancelled' });
    await expect(saveDownload(request)).resolves.toBeUndefined();
  });

  it('renews an ended session and asks again', async () => {
    vi.mocked(renewSession).mockResolvedValue(true);
    answers({ kind: 'error', code: 'session_expired', status: 401 }, { kind: 'saved', bytes: 1 });
    await saveDownload(request);
    expect(download).toHaveBeenCalledTimes(2);
  });

  it.each<[ShellResult, RegExp]>([
    [{ kind: 'error', code: 'failed', status: 404 }, /nothing to download/],
    [{ kind: 'error', code: 'failed', status: 401 }, /session ended/],
    [{ kind: 'error', code: 'insufficient_space' }, /free space/],
  ])('throws words for %j, which the error reader shows', async (result, words) => {
    vi.mocked(renewSession).mockResolvedValue(false);
    answers(result);
    const error = await saveDownload(request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ShellDownloadError);
    expect(downloadErrorDetail(error)).toMatch(words);
  });

  it('refuses without a session', async () => {
    clearSessionToken();
    await expect(saveDownload(request)).rejects.toThrow(ShellDownloadError);
    expect(download).not.toHaveBeenCalled();
  });
});
