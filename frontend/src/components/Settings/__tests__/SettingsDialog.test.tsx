// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useAuthStore } from '@/store/auth';
import { useAppStore } from '@/store/app';
import type { User } from '@/types';

vi.mock('@/components/Session/SecuritySettings', () => ({
  default: () => <div>Security settings</div>,
}));

import SettingsDialog from '../SettingsDialog';

const close = vi.fn();
const renderDialog = () => render(<SettingsDialog open onClose={close} />);

const user: User = {
  id: 'user-1',
  username: 'local-fixture',
  email: '',
  first_name: 'Lena',
  last_name: '',
  memberships: [],
};

describe('Settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user, orgId: 'org-1' });
    useAppStore.getState().setColorScheme('system');
  });

  it('shows the account’s name and the security settings', () => {
    renderDialog();
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByText('Lena')).toBeInTheDocument();
    expect(screen.getByText('Security settings')).toBeInTheDocument();
  });

  it('offers no account deletion, log out, email or role', () => {
    renderDialog();
    expect(screen.queryByText(/Danger Zone|Delete|Logout|Email|Role|local-fixture/)).toBeNull();
  });

  it('sets the colour scheme, and ignores a click on the one already chosen', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(useAppStore.getState().colorScheme).toBe('dark');
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(useAppStore.getState().colorScheme).toBe('dark');
  });

  it('closes', () => {
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledOnce();
  });
});
