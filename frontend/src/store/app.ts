// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { create } from 'zustand';

export type ViewMode = 'grid' | 'list' | 'icon';
export type ColorScheme = 'light' | 'dark' | 'system';

/** A window at least this wide starts with the inspector open. */
export const INSPECTOR_MIN_WINDOW = 1200;

const COLOR_SCHEME_KEY = 'imageprep_color_scheme';
const LAYOUT_KEY = 'imageprep_layout';

const VIEW_MODES: readonly string[] = ['grid', 'list', 'icon'];

/** What the window's layout looked like when the app was last closed: only well-formed values are taken. */
interface Layout {
  sidebarOpen?: boolean;
  inspectorOpen?: boolean;
  batchViewMode?: ViewMode;
  iconSize?: number;
}

function rememberedLayout(): Layout {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? 'null');
    if (typeof saved !== 'object' || saved === null) return {};
    const r = saved as Record<string, unknown>;
    return {
      ...(typeof r.sidebarOpen === 'boolean' ? { sidebarOpen: r.sidebarOpen } : {}),
      ...(typeof r.inspectorOpen === 'boolean' ? { inspectorOpen: r.inspectorOpen } : {}),
      ...(typeof r.batchViewMode === 'string' && VIEW_MODES.includes(r.batchViewMode)
        ? { batchViewMode: r.batchViewMode as ViewMode }
        : {}),
      ...(typeof r.iconSize === 'number' && r.iconSize >= 96 && r.iconSize <= 400
        ? { iconSize: r.iconSize }
        : {}),
    };
  } catch {
    return {};
  }
}

const remembered = rememberedLayout();

interface AppState {
  colorScheme: ColorScheme;
  sidebarOpen: boolean;
  /** The details panel beside the image list: it keeps its width, empty or not, so selecting never moves the list. */
  inspectorOpen: boolean;
  batchViewMode: ViewMode;
  iconSize: number;

  setColorScheme: (scheme: ColorScheme) => void;
  toggleSidebar: () => void;
  toggleInspector: () => void;
  setBatchViewMode: (mode: ViewMode) => void;
  setIconSize: (size: number) => void;
}

export const useAppStore = create<AppState>((set) => ({
  colorScheme: (localStorage.getItem(COLOR_SCHEME_KEY) as ColorScheme) ?? 'system',
  sidebarOpen: remembered.sidebarOpen ?? true,
  // Open where there is room for it beside the list: it takes its width whether or not an image is selected
  inspectorOpen: remembered.inspectorOpen ?? window.innerWidth >= INSPECTOR_MIN_WINDOW,
  batchViewMode: remembered.batchViewMode ?? 'grid',
  iconSize: remembered.iconSize ?? 200,

  setColorScheme: (colorScheme) => {
    localStorage.setItem(COLOR_SCHEME_KEY, colorScheme);
    set({ colorScheme });
  },
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
  toggleInspector: () => set((state) => ({ inspectorOpen: !state.inspectorOpen })),
  setBatchViewMode: (batchViewMode) => set({ batchViewMode }),
  setIconSize: (iconSize) => set({ iconSize }),
}));

// The layout is kept between launches: the sidebar, the details panel and how lists are shown.
useAppStore.subscribe((state, before) => {
  if (
    state.sidebarOpen === before.sidebarOpen &&
    state.inspectorOpen === before.inspectorOpen &&
    state.batchViewMode === before.batchViewMode &&
    state.iconSize === before.iconSize
  ) {
    return;
  }
  try {
    const layout: Layout = {
      sidebarOpen: state.sidebarOpen,
      inspectorOpen: state.inspectorOpen,
      batchViewMode: state.batchViewMode,
      iconSize: state.iconSize,
    };
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // storage blocked: the layout is just not kept
  }
});
