// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configure, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import * as local from '@/api/local';
import { answer, refusal, resetSession } from '@/__tests__/localApi';
import { settle } from '@/__tests__/settle';
import { useImagesStore } from '@/store/images';
import { useNotificationsStore } from '@/store/notifications';
import { useSessionStore } from '@/store/session';
import SecuritySettings from '../SecuritySettings';

// Dialogs and forms are slow to settle in the full coverage run beside the dev stack.
configure({ asyncUtilTimeout: 8000 });

vi.mock('@/api/local', () => ({
  getLocalStatus: vi.fn(),
  getLocalSettings: vi.fn(),
  saveLocalSettings: vi.fn(),
  changePassword: vi.fn(),
  newRecoveryCode: vi.fn(),
  unlockAccount: vi.fn(),
  lockAccount: vi.fn(),
}));

const CODE = '0123-4567-89AB-CDEF-GHJK-MNPQ';
const OLD = 'quiet harbor morning';
const NEXT = 'amber river crossing';

async function renderSettings(passwordProtected: boolean) {
  useSessionStore.setState({ phase: 'open', passwordProtected });
  vi.mocked(local.getLocalSettings).mockResolvedValue(
    answer({ password_protected: passwordProtected, idle_minutes: 20 }),
  );
  render(<SecuritySettings />);
  await settle();
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
function inDialog() {
  const dialog = within(screen.getByRole('dialog'));
  return {
    type: (label: string, value: string) =>
      fireEvent.change(dialog.getByLabelText(label), { target: { value } }),
    press: (name: string) => fireEvent.click(dialog.getByRole('button', { name })),
  };
}
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const toasts = () => useNotificationsStore.getState().toasts.map((t) => t.message);

async function saveCode() {
  expect(await screen.findByRole('status', { name: 'Recovery code' })).toHaveTextContent(CODE);
  fireEvent.click(screen.getByRole('checkbox', { name: 'I have saved my recovery code' }));
  press('Continue');
  await closed();
}

beforeEach(() => {
  resetSession();
  useNotificationsStore.getState().clear();
});

describe('without a password', () => {
  it('says so, and that a password would not encrypt', async () => {
    await renderSettings(false);
    expect(screen.getByText(/No password: anyone using this computer/)).toBeInTheDocument();
    expect(screen.getByText(/privacy screen, not encryption/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Lock now' })).toBeNull();
    expect(screen.queryByText(/no system keychain/)).toBeNull();
  });

  it('sets a password, shows its recovery code once and drops the signed links', async () => {
    vi.mocked(local.changePassword).mockResolvedValue(
      answer({ password_protected: true, recovery_code: CODE }),
    );
    await renderSettings(false);
    useImagesStore.setState({ hasNext: true });
    press('Set a password');
    inDialog().type('New password', NEXT);
    inDialog().type('Confirm new password', NEXT);
    inDialog().press('Set password');

    await saveCode();
    expect(local.changePassword).toHaveBeenCalledWith({ new_password: NEXT });
    expect(useSessionStore.getState()).toMatchObject({ passwordProtected: true, idleMinutes: 20 });
    expect(useImagesStore.getState().hasNext).toBe(false);
    expect(toasts()).toContain('Password set');
  });
});

describe('with a password', () => {
  it('locks now', async () => {
    vi.mocked(local.lockAccount).mockResolvedValue(answer(null));
    await renderSettings(true);
    press('Lock now');
    await settle();
    expect(useSessionStore.getState().phase).toBe('locked');
  });

  it('changes the password, and shows a refusal under the fields', async () => {
    vi.mocked(local.changePassword)
      .mockRejectedValueOnce(refusal(400, { code: 'wrong_password', detail: 'no' }))
      .mockResolvedValue(answer({ password_protected: true, recovery_code: null }));
    await renderSettings(true);
    press('Change password');
    inDialog().type('Current password', 'not it');
    inDialog().type('New password', NEXT);
    inDialog().type('Confirm new password', NEXT);
    inDialog().press('Change password');
    expect(await screen.findByText('That password isn’t right.')).toBeInTheDocument();

    inDialog().type('Current password', OLD);
    inDialog().press('Change password');
    await closed();
    expect(local.changePassword).toHaveBeenLastCalledWith({
      current_password: OLD,
      new_password: NEXT,
    });
    expect(toasts()).toContain('Password changed');
  });

  it('removes the password with null', async () => {
    vi.mocked(local.changePassword).mockResolvedValue(
      answer({ password_protected: false, recovery_code: null }),
    );
    await renderSettings(true);
    press('Remove password');
    inDialog().type('Current password', OLD);
    inDialog().press('Remove password');
    await closed();
    expect(local.changePassword).toHaveBeenCalledWith({
      current_password: OLD,
      new_password: null,
    });
    expect(useSessionStore.getState()).toMatchObject({
      passwordProtected: false,
      idleMinutes: null,
    });
    expect(screen.getByRole('button', { name: 'Set a password' })).toBeInTheDocument();
  });

  it('makes a new recovery code', async () => {
    vi.mocked(local.newRecoveryCode).mockResolvedValue(answer({ recovery_code: CODE }));
    await renderSettings(true);
    press('New recovery code');
    inDialog().type('Current password', OLD);
    inDialog().press('Make a new code');
    await saveCode();
    expect(local.newRecoveryCode).toHaveBeenCalledWith(OLD);
  });

  it('saves the auto-lock minutes, within 1 to 240', async () => {
    vi.mocked(local.saveLocalSettings).mockResolvedValue(
      answer({ password_protected: true, idle_minutes: 45 }),
    );
    await renderSettings(true);
    expect(screen.getByText(/after 20 minutes without input/)).toBeInTheDocument();
    press('Auto-lock');
    inDialog().type('Minutes without input', '241');
    inDialog().type('Current password', OLD);
    inDialog().press('Save');
    expect(await screen.findByText(/whole number of minutes, 1 to 240/)).toBeInTheDocument();
    expect(local.saveLocalSettings).not.toHaveBeenCalled();

    inDialog().type('Minutes without input', '45');
    inDialog().press('Save');
    await closed();
    expect(local.saveLocalSettings).toHaveBeenCalledWith({
      current_password: OLD,
      idle_minutes: 45,
    });
    expect(useSessionStore.getState().idleMinutes).toBe(45);
    expect(screen.getByText(/after 45 minutes without input/)).toBeInTheDocument();
  });

  it('waits out the backoff, and Cancel closes', async () => {
    vi.mocked(local.newRecoveryCode).mockRejectedValue(
      refusal(429, { code: 'too_many_attempts', retry_after: 20 }),
    );
    await renderSettings(true);
    press('New recovery code');
    inDialog().type('Current password', OLD);
    inDialog().press('Make a new code');
    expect(await screen.findByText(/Try again in 20 seconds/)).toBeInTheDocument();
    inDialog().press('Cancel');
    await closed();
  });

  it('shows the default minutes when the settings can’t be read, and the key-file notice', async () => {
    useSessionStore.setState({ secretsInFile: true });
    vi.mocked(local.getLocalSettings).mockRejectedValue(new Error('down'));
    useSessionStore.setState({ phase: 'open', passwordProtected: true });
    render(<SecuritySettings />);
    await settle();
    expect(screen.getByText(/after 15 minutes without input/)).toBeInTheDocument();
    expect(screen.getByText(/no system keychain/)).toBeInTheDocument();
  });
});
