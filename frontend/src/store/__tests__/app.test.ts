// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useAppStore } from '../app';

describe('useAppStore', () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    useAppStore.setState({
      colorScheme: 'light',
      sidebarOpen: true,
      inspectorOpen: true,
      batchViewMode: 'grid',
      iconSize: 200,
    });
  });

  describe('initial state', () => {
    it('has correct defaults', () => {
      const state = useAppStore.getState();
      expect(state.colorScheme).toBe('light');
      expect(state.sidebarOpen).toBe(true);
      expect(state.batchViewMode).toBe('grid');
      expect(state.iconSize).toBe(200);
    });
  });

  describe('toggleSidebar', () => {
    it('toggles sidebar from open to closed', () => {
      useAppStore.getState().toggleSidebar();
      expect(useAppStore.getState().sidebarOpen).toBe(false);
    });

    it('toggles sidebar from closed to open', () => {
      useAppStore.setState({ sidebarOpen: false });
      useAppStore.getState().toggleSidebar();
      expect(useAppStore.getState().sidebarOpen).toBe(true);
    });
  });

  describe('toggleInspector', () => {
    it('toggles', () => {
      useAppStore.setState({ inspectorOpen: true });
      useAppStore.getState().toggleInspector();
      expect(useAppStore.getState().inspectorOpen).toBe(false);
      useAppStore.getState().toggleInspector();
      expect(useAppStore.getState().inspectorOpen).toBe(true);
    });

    it('starts open only in a window wide enough to give it room', async () => {
      const startedIn = async (width: number) => {
        vi.resetModules();
        localStorage.clear(); // nothing remembered: the window decides
        vi.stubGlobal('innerWidth', width);
        const fresh = await import('../app');
        return fresh.useAppStore.getState().inspectorOpen;
      };
      const { INSPECTOR_MIN_WINDOW } = await import('../app');
      expect(await startedIn(INSPECTOR_MIN_WINDOW)).toBe(true);
      expect(await startedIn(INSPECTOR_MIN_WINDOW - 1)).toBe(false);
    });
  });

  describe('the layout kept between launches', () => {
    const startWith = async (saved: unknown) => {
      vi.resetModules();
      localStorage.clear();
      if (saved !== undefined) localStorage.setItem('imageprep_layout', JSON.stringify(saved));
      return (await import('../app')).useAppStore;
    };
    afterEach(() => localStorage.clear());

    it('writes the sidebar, the details panel and the view when they change, and nothing else', async () => {
      const store = await startWith(undefined);
      store.getState().toggleSidebar();
      store.getState().setBatchViewMode('list');
      store.getState().setIconSize(320);
      store.getState().toggleInspector();
      expect(JSON.parse(localStorage.getItem('imageprep_layout')!)).toEqual({
        sidebarOpen: false,
        inspectorOpen: store.getState().inspectorOpen,
        batchViewMode: 'list',
        iconSize: 320,
      });
    });

    it('opens as it was left', async () => {
      const store = await startWith({
        sidebarOpen: false,
        inspectorOpen: false,
        batchViewMode: 'icon',
        iconSize: 144,
      });
      expect(store.getState()).toMatchObject({
        sidebarOpen: false,
        inspectorOpen: false,
        batchViewMode: 'icon',
        iconSize: 144,
      });
    });

    it('takes only well-formed values, and the defaults for the rest', async () => {
      for (const bad of [
        { sidebarOpen: 'no', batchViewMode: 'carousel', iconSize: 99999 },
        { iconSize: 'big', inspectorOpen: 1 },
        'text',
        42,
        null,
      ]) {
        const store = await startWith(bad);
        expect(store.getState(), JSON.stringify(bad)).toMatchObject({
          sidebarOpen: true,
          batchViewMode: 'grid',
          iconSize: 200,
        });
      }
    });

    it('does not fail when the layout cannot be written', async () => {
      const store = await startWith(undefined);
      const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('quota');
      });
      expect(() => store.getState().toggleSidebar()).not.toThrow();
      expect(store.getState().sidebarOpen).toBe(false);
      set.mockRestore();
    });

    it('does not fail on unreadable storage', async () => {
      vi.resetModules();
      localStorage.setItem('imageprep_layout', '{ not json');
      const { useAppStore: store } = await import('../app');
      expect(store.getState().sidebarOpen).toBe(true);
    });
  });

  describe('setColorScheme', () => {
    it('sets dark color scheme', () => {
      useAppStore.getState().setColorScheme('dark');
      expect(useAppStore.getState().colorScheme).toBe('dark');
    });

    it('sets system color scheme', () => {
      useAppStore.getState().setColorScheme('system');
      expect(useAppStore.getState().colorScheme).toBe('system');
    });
  });

  describe('setBatchViewMode', () => {
    it('switches to list view', () => {
      useAppStore.getState().setBatchViewMode('list');
      expect(useAppStore.getState().batchViewMode).toBe('list');
    });

    it('switches to icon view', () => {
      useAppStore.getState().setBatchViewMode('icon');
      expect(useAppStore.getState().batchViewMode).toBe('icon');
    });
  });

  describe('setIconSize', () => {
    it('updates icon size', () => {
      useAppStore.getState().setIconSize(300);
      expect(useAppStore.getState().iconSize).toBe(300);
    });

    it('allows small icon sizes', () => {
      useAppStore.getState().setIconSize(50);
      expect(useAppStore.getState().iconSize).toBe(50);
    });
  });
});
