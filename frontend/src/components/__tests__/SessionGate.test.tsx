// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configure, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as local from '@/api/local';
import * as api from '@/api/endpoints';
import { answer, refusal, resetSession, session, STATUS } from '@/__tests__/localApi';
import { useSessionStore } from '@/store/session';
import { getSessionToken } from '@/utils/sessionToken';
import type { User } from '@/types';
import SessionGate from '../SessionGate';

// Forms are slow to settle in the full coverage run beside the dev stack.
configure({ asyncUtilTimeout: 8000 });

vi.mock('@/api/local', () => ({
  getLocalStatus: vi.fn(),
  getLocalSettings: vi.fn(),
  setupAccount: vi.fn(),
  unlockAccount: vi.fn(),
  recoverAccount: vi.fn(),
  lockAccount: vi.fn(),
  reportActivity: vi.fn(),
}));
vi.mock('@/api/endpoints', () => ({ getMe: vi.fn() }));

const CODE = '0123-4567-89AB-CDEF-GHJK-MNPQ';
const PHRASE = 'quiet harbor morning';
const me = { id: '1', first_name: 'Lena', last_name: '', memberships: [] } as unknown as User;

function renderGate() {
  return render(
    <MemoryRouter initialEntries={['/images']}>
      <Routes>
        <Route element={<SessionGate />}>
          <Route path="/images" element={<div>The images page</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const status = (over: Partial<typeof STATUS>) =>
  vi.mocked(local.getLocalStatus).mockResolvedValue(answer({ ...STATUS, ...over }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const title = (name: string) => screen.findByRole('heading', { level: 1, name });

/** The code is on screen once; Continue waits for the confirmation, then the app opens. */
async function saveCode() {
  expect(await screen.findByRole('status', { name: 'Recovery code' })).toHaveTextContent(CODE);
  expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  expect(getSessionToken()).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: 'I have saved my recovery code' }));
  press('Continue');
  // Waited for here: a gap after the click would let the profile land outside act.
  expect(await screen.findByText('The images page')).toBeInTheDocument();
}

beforeEach(() => {
  resetSession();
  vi.mocked(api.getMe).mockResolvedValue(answer(me));
  vi.mocked(local.setupAccount).mockReset();
  vi.mocked(local.unlockAccount).mockReset();
  vi.mocked(local.recoverAccount).mockReset();
});

describe('first-run setup', () => {
  beforeEach(() => {
    status({ exists: false, password_protected: false });
  });

  it('says the lock is not encryption and takes no default', async () => {
    renderGate();
    expect(await title('Set up ImagePrep')).toBeInTheDocument();
    expect(screen.getByText(/privacy screen, not encryption/)).toBeInTheDocument();
    press('Create');
    expect(await screen.findByText('Choose one.')).toBeInTheDocument();
    expect(local.setupAccount).not.toHaveBeenCalled();
  });

  it('names the app in full, and the window’s title goes back to that name behind it', async () => {
    vi.mocked(local.setupAccount).mockResolvedValue(
      answer({ session: session('fixture-new', null), recovery_code: null }),
    );
    const { APP_NAME } = import.meta.env;
    renderGate();
    await title('Set up ImagePrep');
    expect(screen.getByText(APP_NAME)).toBeInTheDocument();
    expect(document.title).toBe(`Set up ImagePrep | ${APP_NAME}`);
    fireEvent.click(screen.getByRole('radio', { name: 'No password' }));
    press('Create');
    expect(await screen.findByText('The images page')).toBeInTheDocument();
    expect(document.title).toBe(APP_NAME);
  });

  it('creates an account without a password and opens the page asked for', async () => {
    vi.mocked(local.setupAccount).mockResolvedValue(
      answer({ session: session('fixture-new', null), recovery_code: null }),
    );
    renderGate();
    await title('Set up ImagePrep');
    fireEvent.click(screen.getByRole('radio', { name: 'No password' }));
    press('Create');
    expect(await screen.findByText('The images page')).toBeInTheDocument();
    expect(local.setupAccount).toHaveBeenCalledWith({ password_protected: false });
    expect(getSessionToken()).toBe('fixture-new');
  });

  it('checks the password, then shows the recovery code before opening', async () => {
    vi.mocked(local.setupAccount).mockResolvedValue(
      answer({ session: session(), recovery_code: CODE }),
    );
    renderGate();
    await title('Set up ImagePrep');
    type('Your name (optional)', ' Lena ');
    fireEvent.click(screen.getByRole('radio', { name: 'Use a password' }));
    type('Password', 'short');
    type('Confirm password', 'other');
    press('Create');
    expect(await screen.findByText('Use at least 8 characters.')).toBeInTheDocument();
    expect(screen.getByText('The passwords don’t match.')).toBeInTheDocument();

    type('Password', PHRASE);
    type('Confirm password', PHRASE);
    press('Create');
    await saveCode();

    expect(local.setupAccount).toHaveBeenCalledWith({
      password_protected: true,
      password: PHRASE,
      name: 'Lena',
    });
    expect(JSON.stringify(useSessionStore.getState())).not.toContain(CODE);
  });

  it('shows the API’s password rules', async () => {
    vi.mocked(local.setupAccount).mockRejectedValue(
      refusal(400, { code: 'weak_password', detail: 'This password is too common.' }),
    );
    renderGate();
    await title('Set up ImagePrep');
    fireEvent.click(screen.getByRole('radio', { name: 'Use a password' }));
    type('Password', 'password1');
    type('Confirm password', 'password1');
    press('Create');
    expect(await screen.findByText('This password is too common.')).toBeInTheDocument();
  });

  it('goes to the lock screen when the account exists already', async () => {
    vi.mocked(local.setupAccount).mockRejectedValue(refusal(409, { code: 'account_exists' }));
    renderGate();
    await title('Set up ImagePrep');
    status({});
    fireEvent.click(screen.getByRole('radio', { name: 'No password' }));
    press('Create');
    expect(await title('ImagePrep is locked')).toBeInTheDocument();
  });

  it('discloses keys kept in a file', async () => {
    status({ exists: false, secrets_in_file: true });
    renderGate();
    expect(await screen.findByText(/no system keychain/)).toBeInTheDocument();
  });
});

describe('the lock screen', () => {
  beforeEach(() => {
    status({});
  });

  it('refuses a wrong password, clears the field and opens with the right one', async () => {
    vi.mocked(local.unlockAccount)
      .mockRejectedValueOnce(refusal(400, { code: 'wrong_password', detail: 'no' }))
      .mockResolvedValue(answer({ session: session() }));
    renderGate();
    await title('ImagePrep is locked');
    expect(screen.queryByText(/no system keychain/)).toBeNull();

    press('Unlock');
    expect(await screen.findByText('Enter your password.')).toBeInTheDocument();
    type('Password', 'wrong one');
    press('Unlock');
    expect(await screen.findByText('That password isn’t right.')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveValue('');

    type('Password', PHRASE);
    press('Unlock');
    expect(await screen.findByText('The images page')).toBeInTheDocument();
  });

  it('waits out the backoff', async () => {
    vi.mocked(local.unlockAccount).mockRejectedValue(
      refusal(429, { code: 'too_many_attempts', retry_after: 30 }),
    );
    renderGate();
    await title('ImagePrep is locked');
    type('Password', 'wrong one');
    press('Unlock');
    expect(await screen.findByText(/Try again in 30 seconds/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unlock' })).toBeDisabled();
  });

  it('starts over when the account is gone', async () => {
    vi.mocked(local.unlockAccount).mockRejectedValue(refusal(409, { code: 'no_account' }));
    renderGate();
    await title('ImagePrep is locked');
    status({ exists: false });
    type('Password', PHRASE);
    press('Unlock');
    expect(await title('Set up ImagePrep')).toBeInTheDocument();
  });

  it('resets a forgotten password with the recovery code and shows the new one', async () => {
    vi.mocked(local.recoverAccount)
      .mockRejectedValueOnce(refusal(400, { code: 'wrong_recovery_code', detail: 'no' }))
      .mockResolvedValue(answer({ session: session(), recovery_code: CODE }));
    renderGate();
    await title('ImagePrep is locked');
    press('Forgot your password?');
    expect(await title('Reset your password')).toBeInTheDocument();

    type('Recovery code', 'aaaa');
    type('New password', PHRASE);
    type('Confirm new password', PHRASE);
    press('Reset password');
    expect(await screen.findByText('That recovery code isn’t right.')).toBeInTheDocument();

    type('Recovery code', CODE);
    press('Reset password');
    await saveCode();
    expect(local.recoverAccount).toHaveBeenLastCalledWith({
      recovery_code: CODE,
      new_password: PHRASE,
    });
  });

  it('waits out the backoff of recovery too, and goes back', async () => {
    vi.mocked(local.recoverAccount).mockRejectedValue(
      refusal(429, { code: 'too_many_attempts', retry_after: 5 }),
    );
    renderGate();
    await title('ImagePrep is locked');
    press('Forgot your password?');
    type('Recovery code', CODE);
    type('New password', PHRASE);
    type('Confirm new password', PHRASE);
    press('Reset password');
    expect(await screen.findByText(/Try again in 5 seconds/)).toBeInTheDocument();
    press('Back to unlock');
    expect(await title('ImagePrep is locked')).toBeInTheDocument();
  });
});

describe('the other states', () => {
  it('says to open the desktop app when the launch gate refuses', async () => {
    vi.mocked(local.getLocalStatus).mockImplementation(async () => {
      useSessionStore.setState({ phase: 'refused' });
      throw refusal(403, { code: 'launch_refused' });
    });
    renderGate();
    expect(await title('Open ImagePrep from the desktop app')).toBeInTheDocument();
  });

  it('says why the library could not be opened, and offers another try', async () => {
    vi.mocked(local.getLocalStatus).mockRejectedValue(refusal(507, { detail: 'No room.' }));
    renderGate();
    expect(
      await screen.findByRole(
        'heading',
        { name: 'Your library could not be opened' },
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('No room.')).toBeInTheDocument();
    status({});
    press('Try again');
    expect(await title('ImagePrep is locked')).toBeInTheDocument();
  });

  it('retries a profile that failed to load', async () => {
    status({ password_protected: false });
    vi.mocked(local.unlockAccount).mockResolvedValue(
      answer({ session: session('fixture-one', null) }),
    );
    vi.mocked(api.getMe).mockRejectedValueOnce(new Error('down'));
    renderGate();
    expect(await title('Failed to load your profile')).toBeInTheDocument();
    press('Retry');
    await waitFor(() => expect(screen.getByText('The images page')).toBeInTheDocument());
  });
});
