// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What the person asked the system for, over the theme's own look.
 *
 * A Windows contrast theme (`forced-colors`): the browser replaces every colour by the person's few and drops shadows, so
 * whatever was said by a background alone (what is selected, how far along, how much) is gone. Here it is said again with
 * the system's own colours. `forcedColorAdjust: 'none'` is what lets a background through, and `!important` what puts it
 * over the component's own.
 */
const chosen = {
  forcedColorAdjust: 'none',
  backgroundColor: 'Highlight !important',
  color: 'HighlightText !important',
  '& :not(img)': { color: 'inherit !important' },
};
const filled = { forcedColorAdjust: 'none', backgroundColor: 'Highlight !important' };

export const SYSTEM_COLORS = {
  '@media (forced-colors: active)': {
    [[
      '.MuiListItemButton-root.Mui-selected',
      '.MuiMenuItem-root.Mui-selected',
      '.MuiMenuItem-root.Mui-focusVisible',
      '.MuiAutocomplete-option.Mui-focused',
      '.MuiToggleButton-root.Mui-selected',
      '.MuiTableRow-root.Mui-selected',
      '.MuiIconButton-root[aria-pressed="true"]',
    ].join(', ')]: chosen,
    '.MuiButton-root': { border: '1px solid ButtonBorder !important' },
    '.MuiButton-root.Mui-disabled': { borderColor: 'GrayText !important' },
    // Their edges were shadows
    [[
      '.MuiDialog-paper',
      '.MuiPopover-paper',
      '.MuiAutocomplete-paper',
      '.MuiTooltip-tooltip',
      '.MuiAlert-root',
    ].join(', ')]: { border: '1px solid CanvasText !important' },
    // How far along, and how much
    '.MuiLinearProgress-root': { border: '1px solid CanvasText', boxSizing: 'content-box' },
    '.MuiLinearProgress-bar, .MuiSlider-track, .MuiTabs-indicator': filled,
    '.MuiSlider-rail': { border: '1px solid CanvasText', opacity: '1 !important' },
    '.MuiSwitch-track': { border: '1px solid ButtonText !important', opacity: '1 !important' },
    '.MuiSwitch-switchBase.Mui-checked + .MuiSwitch-track': filled,
    '.MuiSwitch-thumb': { forcedColorAdjust: 'none', backgroundColor: 'ButtonText !important' },
    '.MuiSwitch-switchBase.Mui-checked .MuiSwitch-thumb': {
      backgroundColor: 'HighlightText !important',
    },
    '.MuiSwitch-switchBase.Mui-disabled .MuiSwitch-thumb': {
      backgroundColor: 'GrayText !important',
    },
  },
  // MUI's own follow `motion` in the theme; these are the transitions the app's components write themselves
  '@media (prefers-reduced-motion: reduce)': {
    '*, *::before, *::after': { transitionDuration: '0s !important', scrollBehavior: 'auto' },
  },
} as const;
