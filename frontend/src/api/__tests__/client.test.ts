// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import apiClient, { setSessionHooks } from '../client';
import { useAuthStore } from '@/store/auth';
import { clearSessionToken, getSessionToken, setSessionToken } from '@/utils/sessionToken';

type Answer = { status: number; data?: unknown };

/** An adapter that answers each request with the next of `answers`, recording what was sent. */
function scripted(answers: Answer[]) {
  const sent: { authorization: unknown; org: unknown; headers: string[]; url?: string }[] = [];
  const adapter: AxiosAdapter = async (config) => {
    sent.push({
      authorization: config.headers.Authorization,
      org: config.headers['X-Organization-Id'],
      headers: Object.keys(config.headers.toJSON()),
      url: config.url,
    });
    const { status, data } = answers[sent.length - 1] ?? { status: 200 };
    const response = { data, status, statusText: '', headers: {}, config };
    if (status >= 400) {
      throw new AxiosError('refused', 'ERR', config as InternalAxiosRequestConfig, null, response);
    }
    return response;
  };
  apiClient.defaults.adapter = adapter;
  return sent;
}

const adapter = apiClient.defaults.adapter;
const expired = vi.fn<() => Promise<boolean>>();
const refused = vi.fn();

beforeEach(() => {
  setSessionHooks({ expired, refused });
});

afterEach(() => {
  apiClient.defaults.adapter = adapter;
  setSessionHooks(null);
  clearSessionToken();
  useAuthStore.setState({ user: null, orgId: null });
});

describe('apiClient', () => {
  it('uses /api/v1, JSON and no time limit', () => {
    expect(apiClient.defaults.baseURL).toBe('/api/v1');
    expect(apiClient.defaults.headers['Content-Type']).toBe('application/json');
    // A shorter limit here would report a failure for work the API goes on to do.
    expect(apiClient.defaults.timeout).toBe(0);
  });

  it('sends the session and the organization, and never a launch token', async () => {
    setSessionToken('fixture-one');
    useAuthStore.setState({ orgId: 'org-42' });
    const sent = scripted([{ status: 200 }]);

    await apiClient.get('/images/');

    expect(sent[0].authorization).toBe('Bearer fixture-one');
    expect(sent[0].org).toBe('org-42');
    expect(sent[0].headers.join(' ')).not.toMatch(/imageprep/i);
  });

  it('sends neither header while there is no session and no organization', async () => {
    const sent = scripted([{ status: 200 }]);
    await apiClient.get('/local/status/');
    expect(sent[0].authorization).toBeUndefined();
    expect(sent[0].org).toBeUndefined();
  });
});

describe('an ended session (401)', () => {
  it('sends the request again once the session is renewed', async () => {
    setSessionToken('fixture-old');
    expired.mockImplementation(async () => {
      setSessionToken('fixture-new');
      return true;
    });
    const sent = scripted([{ status: 401 }, { status: 200, data: 'ok' }]);

    await expect(apiClient.get('/images/')).resolves.toMatchObject({ data: 'ok' });

    expect(sent.map((s) => s.authorization)).toEqual(['Bearer fixture-old', 'Bearer fixture-new']);
  });

  it('rejects when no new session is to be had (the lock screen)', async () => {
    setSessionToken('fixture-old');
    expired.mockImplementation(async () => {
      clearSessionToken();
      return false;
    });
    const sent = scripted([{ status: 401 }]);

    await expect(apiClient.get('/images/')).rejects.toMatchObject({ response: { status: 401 } });

    expect(sent).toHaveLength(1);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(getSessionToken()).toBeNull();
  });

  it('only retries a request that left with an earlier session, without ending the new one', async () => {
    setSessionToken('fixture-old');
    const sent = scripted([{ status: 401 }, { status: 200 }]);
    const answer = apiClient.defaults.adapter as AxiosAdapter;
    apiClient.defaults.adapter = (async (config) => {
      // The session changes while the first request is on its way.
      if (sent.length === 0) setSessionToken('fixture-new');
      return answer(config);
    }) as AxiosAdapter;

    await apiClient.get('/images/');

    expect(expired).not.toHaveBeenCalled();
    expect(sent.map((s) => s.authorization)).toEqual(['Bearer fixture-old', 'Bearer fixture-new']);
  });

  it('retries once, not for ever', async () => {
    setSessionToken('fixture-old');
    expired.mockResolvedValue(true);
    const sent = scripted([{ status: 401 }, { status: 401 }]);

    await expect(apiClient.get('/images/')).rejects.toMatchObject({ response: { status: 401 } });

    expect(sent).toHaveLength(2);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a request that carried no session', async () => {
    scripted([{ status: 401 }]);
    await expect(apiClient.get('/images/')).rejects.toBeDefined();
    expect(expired).not.toHaveBeenCalled();
  });
});

describe('the launch gate (403 launch_refused)', () => {
  it('says the page is outside the desktop app', async () => {
    scripted([{ status: 403, data: { code: 'launch_refused' } }]);
    await expect(apiClient.get('/local/status/')).rejects.toBeDefined();
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('reads the code from a Blob body too (a ZIP download)', async () => {
    scripted([{ status: 403, data: new Blob([JSON.stringify({ code: 'launch_refused' })]) }]);
    await expect(apiClient.get('/x/', { responseType: 'blob' })).rejects.toBeDefined();
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another code', { code: 'main_process_only' }],
    ['a Blob that is not JSON', new Blob(['nope'])],
    ['no body', undefined],
  ])('leaves another 403 alone: %s', async (_name, data) => {
    scripted([{ status: 403, data }]);
    await expect(apiClient.get('/x/')).rejects.toBeDefined();
    expect(refused).not.toHaveBeenCalled();
  });
});
