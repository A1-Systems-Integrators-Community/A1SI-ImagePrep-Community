// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
//
// The system palettes the three platforms publish, light and dark. The only hex values in the app live here and in
// accent.ts: macOS (NSColor window, control, label and separator colours), Windows 11 (Fluent layer, card and
// stroke tokens) and GNOME (libadwaita window, view, headerbar and card colours). The OS accent is not here: see
// accent.ts.
import type { Mode, Platform } from './platform';

export interface Palette {
  /** The page behind everything (`background.default`). */
  window: string;
  /** Cards, dialogs, menus and popovers (`background.paper`). */
  raised: string;
  sidebar: string;
  /** The top bar; macOS lays it translucent over the content. */
  bar: string;
  text: string;
  /** Secondary text; 4.5:1 on every surface above, stronger than the OS's own 50% grey. */
  textSecondary: string;
  textDisabled: string;
  /** Hairlines between regions: decorative, so not held to 3:1. */
  divider: string;
  /** The edge of an input or an unchecked box: 3:1 on `raised` and `window`. */
  inputBorder: string;
  /** A neutral button or input fill, and its hover. */
  control: string;
  controlHover: string;
  /** Hover and selected rows (translucent over any surface). */
  hover: string;
  selected: string;
  /** Status colours that read as text on `raised` (4.5:1). */
  error: string;
  warning: string;
  success: string;
  info: string;
  /** Shadow colour, as `r, g, b`. */
  shadow: string;
}

export const PALETTES: Record<Platform, Record<Mode, Palette>> = {
  macos: {
    light: {
      window: '#F5F5F7',
      raised: '#FFFFFF',
      sidebar: '#ECECEF',
      bar: '#F5F5F7',
      text: '#1D1D1F',
      textSecondary: '#5C5C62',
      textDisabled: '#A1A1A6',
      divider: 'rgba(0, 0, 0, 0.1)',
      inputBorder: '#88888D',
      control: '#FFFFFF',
      controlHover: '#F0F0F2',
      hover: 'rgba(0, 0, 0, 0.05)',
      selected: 'rgba(0, 0, 0, 0.08)',
      error: '#D70015',
      warning: '#9C4A00',
      success: '#1F7A33',
      info: '#0062CC',
      shadow: '0, 0, 0',
    },
    dark: {
      window: '#1E1E20',
      raised: '#2C2C2E',
      sidebar: '#262628',
      bar: '#2A2A2C',
      text: '#F2F2F7',
      textSecondary: '#A8A8AE',
      textDisabled: '#636366',
      divider: 'rgba(255, 255, 255, 0.12)',
      inputBorder: '#8A8A90',
      control: '#48484A',
      controlHover: '#545456',
      hover: 'rgba(255, 255, 255, 0.07)',
      selected: 'rgba(255, 255, 255, 0.12)',
      error: '#FF6961',
      warning: '#FFB340',
      success: '#32D74B',
      info: '#64A8FF',
      shadow: '0, 0, 0',
    },
  },
  windows: {
    light: {
      window: '#F3F3F3',
      raised: '#FFFFFF',
      sidebar: '#EEEEEE',
      bar: '#F3F3F3',
      text: '#1A1A1A',
      textSecondary: '#555555',
      textDisabled: '#A0A0A0',
      divider: '#E5E5E5',
      inputBorder: '#868686',
      control: '#FBFBFB',
      controlHover: '#F6F6F6',
      hover: 'rgba(0, 0, 0, 0.04)',
      selected: 'rgba(0, 0, 0, 0.06)',
      error: '#C42B1C',
      warning: '#9D5D00',
      success: '#0F7B0F',
      info: '#005FB8',
      shadow: '0, 0, 0',
    },
    dark: {
      window: '#202020',
      raised: '#2B2B2B',
      sidebar: '#1C1C1C',
      bar: '#202020',
      text: '#FFFFFF',
      textSecondary: '#C5C5C5',
      textDisabled: '#7A7A7A',
      divider: '#3A3A3A',
      inputBorder: '#8A8A8A',
      control: '#363636',
      controlHover: '#3D3D3D',
      hover: 'rgba(255, 255, 255, 0.06)',
      selected: 'rgba(255, 255, 255, 0.09)',
      error: '#FF99A4',
      warning: '#FCE100',
      success: '#6CCB5F',
      info: '#60CDFF',
      shadow: '0, 0, 0',
    },
  },
  linux: {
    light: {
      window: '#FAFAFB',
      raised: '#FFFFFF',
      sidebar: '#EBEBED',
      bar: '#EBEBED',
      text: '#1F1F23',
      textSecondary: '#5E5E64',
      textDisabled: '#A0A0A6',
      divider: 'rgba(0, 0, 6, 0.15)',
      inputBorder: '#8A8A90',
      control: '#EAEAEC',
      controlHover: '#E0E0E3',
      hover: 'rgba(0, 0, 6, 0.06)',
      selected: 'rgba(0, 0, 6, 0.1)',
      error: '#C01C28',
      warning: '#8F5902',
      success: '#1B7C4B',
      info: '#1C71D8',
      shadow: '0, 0, 6',
    },
    dark: {
      window: '#242428',
      raised: '#303034',
      sidebar: '#2E2E32',
      bar: '#2E2E32',
      text: '#FFFFFF',
      textSecondary: '#B4B4BA',
      textDisabled: '#78787E',
      divider: 'rgba(255, 255, 255, 0.15)',
      inputBorder: '#8E8E94',
      control: '#3D3D41',
      controlHover: '#48484C',
      hover: 'rgba(255, 255, 255, 0.07)',
      selected: 'rgba(255, 255, 255, 0.12)',
      error: '#FF7B63',
      warning: '#F8E45C',
      success: '#8FF0A4',
      info: '#78AEED',
      shadow: '0, 0, 0',
    },
  },
};
