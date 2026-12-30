// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosAdapter } from 'axios';
import apiClient from '@/api/client';
import * as local from '@/api/local';
import { answer, refusal, resetSession, session, STATUS } from '@/__tests__/localApi';
import { useImagesStore } from '@/store/images';
import { useNotificationsStore } from '@/store/notifications';
import { getSessionToken, setSessionToken } from '@/utils/sessionToken';
import { useSessionStore } from '../session';
import { useAuthStore } from '../auth';

vi.mock('@/api/local', () => ({
  getLocalStatus: vi.fn(),
  getLocalSettings: vi.fn(),
  unlockAccount: vi.fn(),
  lockAccount: vi.fn(),
}));

const state = () => useSessionStore.getState();
const status = (over: Partial<typeof STATUS>) =>
  vi.mocked(local.getLocalStatus).mockResolvedValue(answer({ ...STATUS, ...over }));

beforeEach(() => {
  resetSession();
  vi.mocked(local.unlockAccount).mockReset();
});

describe('start', () => {
  it('shows first-run setup when there is no account, dropping an old token', async () => {
    setSessionToken('fixture-stale');
    status({ exists: false, password_protected: false, secrets_in_file: true });
    await state().start();
    expect(state().phase).toBe('setup');
    expect(state().secretsInFile).toBe(true);
    expect(getSessionToken()).toBeNull();
  });

  it('locks a password account with no session, keeping the backoff left', async () => {
    status({ retry_after: 40 });
    await state().start();
    expect(state()).toMatchObject({ phase: 'locked', passwordProtected: true, retryAfter: 40 });
  });

  it('signs an account without a password straight in, sending no password', async () => {
    status({ password_protected: false });
    vi.mocked(local.unlockAccount).mockResolvedValue(
      answer({ session: session('fixture-silent', null) }),
    );
    await state().start();
    expect(state()).toMatchObject({ phase: 'open', idleMinutes: null });
    expect(local.unlockAccount).toHaveBeenCalledWith();
    expect(getSessionToken()).toBe('fixture-silent');
  });

  it('keeps a session over a reload and asks for its idle timeout', async () => {
    setSessionToken('fixture-kept');
    status({});
    vi.mocked(local.getLocalSettings).mockResolvedValue(
      answer({ password_protected: true, idle_minutes: 30 }),
    );
    await state().start();
    expect(state()).toMatchObject({ phase: 'open', idleMinutes: 30 });
    expect(local.unlockAccount).not.toHaveBeenCalled();
  });

  it('keeps a session without a password over a reload', async () => {
    setSessionToken('fixture-kept');
    status({ password_protected: false });
    await state().start();
    expect(state()).toMatchObject({ phase: 'open', idleMinutes: null });
  });

  it('asks again when an answer went wrong, and nobody hears of it', async () => {
    vi.useFakeTimers();
    status({});
    vi.mocked(local.getLocalStatus).mockRejectedValueOnce(refusal(500, {}));
    const started = state().start();
    await vi.runAllTimersAsync();
    await started;
    vi.useRealTimers();
    expect(state().phase).toBe('locked');
  });

  it.each([
    [
      'the engine’s own words',
      refusal(507, { detail: 'There is no room on the disk.' }),
      /no room/,
    ],
    ['plain words when it gave none', refusal(500, {}), /Something went wrong inside ImagePrep/],
    ['plain words for a fault of the page', new Error('down'), /Something went wrong/],
  ])('says why the library could not be opened, in %s', async (_name, failed, words) => {
    vi.useFakeTimers();
    status({ password_protected: false });
    vi.mocked(local.unlockAccount).mockRejectedValue(failed);
    const started = state().start();
    await vi.runAllTimersAsync();
    await started;
    vi.useRealTimers();
    expect(state().phase).toBe('failed');
    expect(state().failure).toMatch(words);
    expect(local.unlockAccount).toHaveBeenCalledTimes(3);
  });

  it('asks once for two starts at the same time (StrictMode)', async () => {
    status({});
    await Promise.all([state().start(), state().start()]);
    expect(local.getLocalStatus).toHaveBeenCalledTimes(1);
  });
});

describe('unlock and lock', () => {
  it('opens with the password, which is kept nowhere', async () => {
    vi.mocked(local.unlockAccount).mockResolvedValue(answer({ session: session() }));
    await state().unlock('quiet harbor morning');
    expect(state()).toMatchObject({ phase: 'open', passwordProtected: true, idleMinutes: 15 });
    expect(JSON.stringify(state())).not.toContain('quiet harbor');
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('quiet harbor');
  });

  it('locks the screen at once, however long there is no engine to end the session', async () => {
    let done: (value: never) => void = () => {};
    vi.mocked(local.lockAccount).mockReturnValue(new Promise((resolve) => (done = resolve)));
    setSessionToken('fixture-one');
    useSessionStore.setState({ phase: 'open', passwordProtected: true });
    const locking = state().lock();
    expect(state().phase).toBe('locked');
    expect(getSessionToken()).toBeNull();
    // The token it ends goes with it, for the page has forgotten it
    expect(local.lockAccount).toHaveBeenCalledWith('fixture-one');

    // It ends every session, so a new one waits until it is through
    vi.mocked(local.unlockAccount).mockResolvedValue(answer({ session: session() }));
    const unlocking = state().unlock('quiet harbor morning');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(local.unlockAccount).not.toHaveBeenCalled();
    done(answer(null) as never);
    await Promise.all([locking, unlocking]);
    expect(state().phase).toBe('open');
  });

  it('asks again when an engine ended over it, or the shell had no room for it', async () => {
    vi.mocked(local.lockAccount)
      .mockRejectedValueOnce(refusal(503, { code: 'engine_restarted' }))
      .mockRejectedValueOnce(refusal(503, { code: 'busy' }))
      .mockResolvedValueOnce(answer(null) as never);
    setSessionToken('fixture-one');
    useSessionStore.setState({ phase: 'open', passwordProtected: true });
    await state().lock();
    expect(local.lockAccount).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['the API answers', () => Promise.resolve(answer(null))],
    ['the session had ended', () => Promise.reject(refusal(401, { code: 'session_expired' }))],
  ])('locks and drops the library when %s', async (_name, locked) => {
    vi.mocked(local.lockAccount).mockImplementation(locked);
    setSessionToken('fixture-one');
    useSessionStore.setState({ phase: 'open', passwordProtected: true });
    useAuthStore.setState({ orgId: 'org-1' });
    useImagesStore.setState({ hasNext: true });
    useNotificationsStore.getState().addToast({ message: 'holiday.jpg', severity: 'info' });

    await state().lock();

    expect(state().phase).toBe('locked');
    expect(getSessionToken()).toBeNull();
    expect(useAuthStore.getState().orgId).toBeNull();
    expect(useImagesStore.getState().hasNext).toBe(false);
    expect(useNotificationsStore.getState().toasts).toEqual([]);
  });

  it('applies a settings change to the open session', () => {
    state().applySettings({ password_protected: true, idle_minutes: 5 });
    expect(state()).toMatchObject({ passwordProtected: true, idleMinutes: 5 });
    state().applySettings({ password_protected: false, idle_minutes: 5 });
    expect(state()).toMatchObject({ passwordProtected: false, idleMinutes: null });
  });
});

describe('an ended session, through the API client', () => {
  const adapter = apiClient.defaults.adapter;
  /** 401 until the request carries `good`. */
  function refuseUntil(good: string) {
    apiClient.defaults.adapter = (async (config) => {
      const ok = config.headers.Authorization === `Bearer ${good}`;
      const response = { data: '', status: ok ? 200 : 401, statusText: '', headers: {}, config };
      if (!ok) throw new AxiosError('x', 'ERR', config, null, response);
      return response;
    }) as AxiosAdapter;
  }
  beforeEach(() => {
    setSessionToken('fixture-old');
    useSessionStore.setState({ phase: 'open', passwordProtected: false });
  });
  afterEach(() => {
    apiClient.defaults.adapter = adapter;
  });

  it('renews silently without a password, once for requests refused together', async () => {
    refuseUntil('fixture-new');
    vi.mocked(local.unlockAccount).mockResolvedValue(
      answer({ session: session('fixture-new', null) }),
    );
    await Promise.all([apiClient.get('/a/'), apiClient.get('/b/')]);
    expect(local.unlockAccount).toHaveBeenCalledTimes(1);
    expect(state().phase).toBe('open');
  });

  it('shows the lock screen for a password account', async () => {
    refuseUntil('never');
    useSessionStore.setState({ passwordProtected: true });
    await expect(apiClient.get('/a/')).rejects.toBeDefined();
    expect(state().phase).toBe('locked');
    expect(local.unlockAccount).not.toHaveBeenCalled();
    expect(getSessionToken()).toBeNull();
  });

  it('asks for the password when one was set meanwhile', async () => {
    refuseUntil('never');
    vi.mocked(local.unlockAccount).mockRejectedValue(refusal(400, { code: 'password_required' }));
    await expect(apiClient.get('/a/')).rejects.toBeDefined();
    expect(state()).toMatchObject({ phase: 'locked', passwordProtected: true });
  });

  it('starts over when the account is gone', async () => {
    refuseUntil('never');
    vi.mocked(local.unlockAccount).mockRejectedValue(refusal(409, { code: 'no_account' }));
    status({ exists: false, password_protected: false });
    await expect(apiClient.get('/a/')).rejects.toBeDefined();
    await vi.waitFor(() => expect(state().phase).toBe('setup'));
  });

  it('says the page is outside the desktop app on launch_refused', async () => {
    apiClient.defaults.adapter = (async (config) => {
      const response = {
        data: { code: 'launch_refused' },
        status: 403,
        statusText: '',
        headers: {},
        config,
      };
      throw new AxiosError('x', 'ERR', config, null, response);
    }) as AxiosAdapter;
    await expect(apiClient.get('/a/')).rejects.toBeDefined();
    expect(state().phase).toBe('refused');
  });
});
