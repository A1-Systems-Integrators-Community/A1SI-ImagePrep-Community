// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, beforeEach } from 'vitest';
import { useAuthStore } from '../auth';
import type { User } from '@/types';

const user: User = {
  id: 'user-1',
  username: 'local-fixture',
  email: '',
  first_name: 'My library',
  last_name: '',
  memberships: [
    {
      id: 'm1',
      role: 'owner',
      joined_at: '2026-12-08T00:00:00Z',
      organization: {
        id: 'org-1',
        name: 'My library',
        slug: 'my-library',
        is_active: true,
        created_at: '2026-12-08T00:00:00Z',
      },
    },
  ],
};

describe('useAuthStore', () => {
  beforeEach(() => useAuthStore.getState().reset());

  it('takes the account’s organization from its first membership', () => {
    useAuthStore.getState().setUser(user);
    expect(useAuthStore.getState().user).toBe(user);
    expect(useAuthStore.getState().orgId).toBe('org-1');
  });

  it('has no organization without a membership', () => {
    useAuthStore.getState().setUser({ ...user, memberships: [] });
    expect(useAuthStore.getState().orgId).toBeNull();
  });

  it('keeps no token', () => {
    expect(Object.keys(useAuthStore.getState())).not.toContain('token');
  });

  it('forgets the account on reset', () => {
    useAuthStore.getState().setUser(user);
    useAuthStore.getState().reset();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().orgId).toBeNull();
  });
});
