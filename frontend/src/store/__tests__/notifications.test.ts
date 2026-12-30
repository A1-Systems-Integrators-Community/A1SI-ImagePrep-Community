// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { useNotificationsStore } from '../notifications';

describe('useNotificationsStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useNotificationsStore.setState({
      toasts: [],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('addToast', () => {
    it('adds a toast with a generated id', () => {
      useNotificationsStore.getState().addToast({
        message: 'Upload complete',
        severity: 'success',
      });
      const toasts = useNotificationsStore.getState().toasts;
      expect(toasts).toHaveLength(1);
      expect(toasts[0].message).toBe('Upload complete');
      expect(toasts[0].severity).toBe('success');
      expect(toasts[0].id).toMatch(/^toast-/);
    });

    it('adds multiple toasts with unique ids', () => {
      const store = useNotificationsStore.getState();
      store.addToast({ message: 'First', severity: 'info' });
      store.addToast({ message: 'Second', severity: 'warning' });
      const toasts = useNotificationsStore.getState().toasts;
      expect(toasts).toHaveLength(2);
      expect(toasts[0].id).not.toBe(toasts[1].id);
    });
  });

  describe('dismissToast', () => {
    it('removes a specific toast by id', () => {
      useNotificationsStore.getState().addToast({ message: 'A', severity: 'info' });
      useNotificationsStore.getState().addToast({ message: 'B', severity: 'info' });
      const toasts = useNotificationsStore.getState().toasts;
      const idToRemove = toasts[0].id;

      useNotificationsStore.getState().dismissToast(idToRemove);
      const remaining = useNotificationsStore.getState().toasts;
      expect(remaining).toHaveLength(1);
      expect(remaining[0].message).toBe('B');
    });

    it('is a no-op for a non-existent id', () => {
      useNotificationsStore.getState().addToast({ message: 'A', severity: 'info' });
      useNotificationsStore.getState().dismissToast('nonexistent');
      expect(useNotificationsStore.getState().toasts).toHaveLength(1);
    });
  });

  describe('auto-dismiss timer', () => {
    it('auto-dismisses after default 5s duration', () => {
      useNotificationsStore.getState().addToast({ message: 'Temp', severity: 'info' });
      expect(useNotificationsStore.getState().toasts).toHaveLength(1);

      vi.advanceTimersByTime(5000);
      expect(useNotificationsStore.getState().toasts).toHaveLength(0);
    });

    it('respects custom duration', () => {
      useNotificationsStore.getState().addToast({
        message: 'Custom',
        severity: 'warning',
        duration: 2000,
      });
      expect(useNotificationsStore.getState().toasts).toHaveLength(1);

      vi.advanceTimersByTime(1999);
      expect(useNotificationsStore.getState().toasts).toHaveLength(1);

      vi.advanceTimersByTime(1);
      expect(useNotificationsStore.getState().toasts).toHaveLength(0);
    });

    it('does not auto-dismiss when duration is 0', () => {
      useNotificationsStore.getState().addToast({
        message: 'Sticky',
        severity: 'error',
        duration: 0,
      });

      vi.advanceTimersByTime(60000);
      expect(useNotificationsStore.getState().toasts).toHaveLength(1);
    });
  });

  // The layout shows only the first toast, so a queued one's time starts when it is shown.
  describe('queued toasts', () => {
    const messages = () => useNotificationsStore.getState().toasts.map((t) => t.message);

    it('gives the second toast its full 5 s after the first expires', () => {
      const { addToast } = useNotificationsStore.getState();
      addToast({ message: 'a.jpg: upload failed', severity: 'error' });
      vi.advanceTimersByTime(3000);
      addToast({ message: 'b.jpg: upload failed', severity: 'error' });

      vi.advanceTimersByTime(2000);
      expect(messages()).toEqual(['b.jpg: upload failed']);

      vi.advanceTimersByTime(4999);
      expect(messages()).toEqual(['b.jpg: upload failed']);
      vi.advanceTimersByTime(1);
      expect(messages()).toEqual([]);
    });

    it('gives the second toast its full 5 s after the first is closed by hand', () => {
      const { addToast, dismissToast } = useNotificationsStore.getState();
      addToast({ message: 'First', severity: 'info' });
      addToast({ message: 'Second', severity: 'info' });
      vi.advanceTimersByTime(4000);
      dismissToast(useNotificationsStore.getState().toasts[0].id);

      vi.advanceTimersByTime(4999);
      expect(messages()).toEqual(['Second']);
      vi.advanceTimersByTime(1);
      expect(messages()).toEqual([]);
    });

    it('starts no timer for a toast queued behind one that stays until closed', () => {
      const { addToast, dismissToast } = useNotificationsStore.getState();
      addToast({ message: 'Sticky', severity: 'error', duration: 0 });
      addToast({ message: 'Queued', severity: 'info' });
      vi.advanceTimersByTime(60000);
      expect(messages()).toEqual(['Sticky', 'Queued']);

      dismissToast(useNotificationsStore.getState().toasts[0].id);
      vi.advanceTimersByTime(4999);
      expect(messages()).toEqual(['Queued']);
      vi.advanceTimersByTime(1);
      expect(messages()).toEqual([]);
    });

    it('keeps the first toast’s timer when a queued one is closed', () => {
      const { addToast, dismissToast } = useNotificationsStore.getState();
      addToast({ message: 'First', severity: 'info' });
      addToast({ message: 'Second', severity: 'info' });
      vi.advanceTimersByTime(2000);
      dismissToast(useNotificationsStore.getState().toasts[1].id);

      vi.advanceTimersByTime(2999);
      expect(messages()).toEqual(['First']);
      vi.advanceTimersByTime(1);
      expect(messages()).toEqual([]);
    });
  });

  describe('clear', () => {
    it('drops every toast', () => {
      const { addToast, clear } = useNotificationsStore.getState();
      addToast({ message: 'First', severity: 'info' });
      addToast({ message: 'Second', severity: 'info' });
      clear();
      expect(useNotificationsStore.getState().toasts).toEqual([]);
    });
  });
});
