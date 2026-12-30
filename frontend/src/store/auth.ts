// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { create } from 'zustand';
import type { User } from '@/types';

interface AuthState {
  user: User | null;
  /** The account's one organization, which the API client sends as `X-Organization-Id`. */
  orgId: string | null;

  setUser: (user: User) => void;
  reset: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  orgId: null,

  setUser: (user) => set({ user, orgId: user.memberships?.[0]?.organization.id ?? null }),

  reset: () => set({ user: null, orgId: null }),
}));
