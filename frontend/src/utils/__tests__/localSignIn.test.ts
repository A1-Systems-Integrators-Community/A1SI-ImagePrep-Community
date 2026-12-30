// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, afterEach } from 'vitest';
import apiClient from '@/api/client';
import * as local from '@/api/local';
import { refusal } from '@/__tests__/localApi';
import { setPageModule } from '@/modules';
import { dropSignedLinks } from '@/store/reset';
import { useImagesStore } from '@/store/images';
import { localFailure } from '../localErrors';
import { clearSessionToken, getSessionToken, setSessionToken } from '../sessionToken';

afterEach(() => {
  vi.restoreAllMocks();
  clearSessionToken();
});

describe('the session token', () => {
  it('is kept in sessionStorage, not localStorage', () => {
    setSessionToken('fixture-one');
    expect(sessionStorage.getItem('imageprep.session')).toBe('fixture-one');
    expect(JSON.stringify({ ...localStorage })).not.toContain('fixture-one');
    clearSessionToken();
    expect(getSessionToken()).toBeNull();
  });

  it('is held in memory where storage is unavailable', () => {
    for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new Error('blocked');
      });
    }
    setSessionToken('fixture-two');
    expect(getSessionToken()).toBe('fixture-two');
    clearSessionToken();
    expect(getSessionToken()).toBeNull();
  });
});

describe('localFailure', () => {
  it.each([
    [{ code: 'wrong_password', detail: 'x' }, 'That password isn’t right.'],
    [{ code: 'weak_password', detail: 'Too common.' }, 'Too common.'],
    [{ code: 'something_new', detail: 'The API’s words.' }, 'The API’s words.'],
    [{ idle_minutes: ['Ensure this value is at least 1.'] }, 'Ensure this value is at least 1.'],
    [{}, 'That didn’t work. Try again.'],
    ['<html>', 'That didn’t work. Try again.'],
  ])('words %j', (data, message) => {
    expect(localFailure(refusal(400, data)).message).toBe(message);
  });

  it('gives the wait of a backoff', () => {
    const failure = localFailure(refusal(429, { code: 'too_many_attempts', retry_after: 80 }));
    expect(failure).toMatchObject({ code: 'too_many_attempts', retryAfter: 80 });
  });

  it('says when nothing answered', () => {
    expect(localFailure(new Error('down')).message).toBe('That didn’t work. Try again.');
  });
});

describe('the /local/ endpoints', () => {
  it('sends the bodies the API expects', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({});
    const get = vi.spyOn(apiClient, 'get').mockResolvedValue({});

    await local.getLocalStatus();
    await local.getLocalSettings();
    await local.setupAccount({ password_protected: false });
    await local.unlockAccount();
    await local.unlockAccount('p');
    await local.recoverAccount({ recovery_code: 'c', new_password: 'n' });
    await local.lockAccount('t');
    await local.reportActivity();
    await local.changePassword({ new_password: null });
    await local.newRecoveryCode('p');
    await local.saveLocalSettings({ idle_minutes: 5 });

    expect(get.mock.calls).toEqual([['/local/status/'], ['/local/settings/']]);
    expect(post.mock.calls).toEqual([
      ['/local/setup/', { password_protected: false }],
      ['/local/unlock/', {}],
      ['/local/unlock/', { password: 'p' }],
      ['/local/recover/', { recovery_code: 'c', new_password: 'n' }],
      ['/local/lock/', null, { _retry: true, _token: 't' }],
      ['/local/activity/'],
      ['/local/password/', { new_password: null }],
      ['/local/recovery-code/', { current_password: 'p' }],
      ['/local/settings/', { idle_minutes: 5 }],
    ]);
  });
});

describe('dropSignedLinks', () => {
  it('drops the lists that hold them, and a module’s', () => {
    const own = vi.fn();
    setPageModule({ dropSignedLinks: own });
    useImagesStore.setState({ hasNext: true });
    dropSignedLinks();
    expect(useImagesStore.getState().hasNext).toBe(false);
    expect(own).toHaveBeenCalledOnce();
    setPageModule({});
    expect(dropSignedLinks).not.toThrow();
  });
});
