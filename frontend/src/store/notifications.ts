// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { create } from 'zustand';
import type { Toast } from '@/types';

/** How long a toast stays up once shown, unless it sets its own `duration` (0: until dismissed). */
const DEFAULT_TOAST_MS = 5000;

interface NotificationsState {
  toasts: Toast[];

  addToast: (toast: Omit<Toast, 'id'>) => void;
  dismissToast: (id: string) => void;
  /** Drop every toast (the lock screen: they can name files). */
  clear: () => void;
}

let toastCounter = 0;

export const useNotificationsStore = create<NotificationsState>((set) => ({
  toasts: [],

  addToast: (toast) => {
    const id = `toast-${++toastCounter}`;
    set((state) => ({
      toasts: [...state.toasts, { ...toast, id }],
    }));
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),

  clear: () => set({ toasts: [] }),
}));

// The layout shows one toast at a time, the first in the queue, so only that one's timer runs: a
// toast queued behind another gets its whole duration once it is shown, rather than expiring unseen.
let shown: { id: string; timer: ReturnType<typeof setTimeout> | null } | null = null;

useNotificationsStore.subscribe(({ toasts }) => {
  const first = toasts[0];
  if (shown?.id === first?.id) return;
  if (shown?.timer) clearTimeout(shown.timer);
  shown = null;
  if (!first) return;
  const duration = first.duration ?? DEFAULT_TOAST_MS;
  shown = {
    id: first.id,
    timer:
      duration > 0
        ? setTimeout(() => useNotificationsStore.getState().dismissToast(first.id), duration)
        : null,
  };
});
