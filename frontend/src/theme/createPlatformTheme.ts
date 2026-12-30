// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
//
// One MUI theme per platform and mode: the platform's fonts, surfaces, corner radii, control density, button style,
// focus rings and scrollbars, with the OS accent (accent.ts) as the only brand-free colour.
import { createTheme, type Components, type Theme, type ThemeOptions } from '@mui/material/styles';
import { accentOnSurface, resolveAccent } from './accent';
import { contrast, withAlpha } from './color';
import { PALETTES, type Palette } from './palettes';
import type { Mode, Platform } from './platform';
import { SYSTEM_COLORS } from './systemColors';

declare module '@mui/material/styles' {
  interface TypeText {
    /** The accent as readable text (4.5:1): `sx={{ color: 'text.accent' }}`. `primary.main` is a fill. */
    accent: string;
  }
}

interface Spec {
  fonts: string;
  mono: string;
  /** Weight of headings and of the app's titles. */
  heading: number;
  radius: { control: number; card: number; dialog: number; menu: number; chip: number };
  /** Control heights in px (medium, small). */
  height: { medium: number; small: number };
}

const SPECS: Record<Platform, Spec> = {
  macos: {
    fonts:
      '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Helvetica Neue", Helvetica, Arial, sans-serif',
    mono: 'ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace',
    heading: 600,
    radius: { control: 6, card: 10, dialog: 12, menu: 8, chip: 5 },
    height: { medium: 30, small: 24 },
  },
  windows: {
    fonts:
      '"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", system-ui, Tahoma, Arial, sans-serif',
    mono: 'Consolas, "Cascadia Mono", "Courier New", monospace',
    heading: 600,
    radius: { control: 4, card: 8, dialog: 8, menu: 8, chip: 4 },
    height: { medium: 32, small: 26 },
  },
  linux: {
    fonts:
      'Cantarell, "Adwaita Sans", "Inter", system-ui, "Noto Sans", "Ubuntu", "DejaVu Sans", sans-serif',
    mono: '"Adwaita Mono", "Source Code Pro", "DejaVu Sans Mono", monospace',
    heading: 700,
    radius: { control: 6, card: 12, dialog: 12, menu: 12, chip: 6 },
    height: { medium: 34, small: 28 },
  },
};

/** Elevation shadows, 0 to 24 as MUI wants them: a few real ones, the rest repeat the last. */
function shadows(platform: Platform, mode: Mode, shadow: string): Theme['shadows'] {
  const k = mode === 'light' ? 1 : 2.4;
  const s = (a: number) => `rgba(${shadow}, ${+(a * k).toFixed(3)})`;
  const small =
    platform === 'macos'
      ? `0 0.5px 1px ${s(0.14)}, 0 0 0 0.5px ${s(0.06)}`
      : platform === 'windows'
        ? `0 1px 2px ${s(0.06)}`
        : `0 1px 2px ${s(0.1)}, 0 1px 3px ${s(0.08)}`;
  const medium = `0 2px 8px ${s(0.12)}, 0 0 0 0.5px ${s(0.08)}`;
  const menu = `0 8px 24px ${s(0.2)}, 0 0 0 0.5px ${s(0.14)}`;
  const dialog =
    platform === 'windows'
      ? `0 32px 64px ${s(0.28)}, 0 2px 21px ${s(0.2)}`
      : `0 20px 48px ${s(0.3)}, 0 0 0 0.5px ${s(0.16)}`;
  const out: string[] = ['none', small, small, medium, medium];
  for (let i = 5; i <= 12; i++) out.push(menu);
  for (let i = 13; i <= 24; i++) out.push(dialog);
  return out as Theme['shadows'];
}

export function createPlatformTheme(
  platform: Platform,
  mode: Mode,
  accent: string | null = null,
): Theme {
  const spec = SPECS[platform];
  const P: Palette = PALETTES[platform][mode];
  const A = resolveAccent(platform, mode, accent, P.window);
  const accentText = accentOnSurface(A.main, P.raised, mode);
  // The accent as text on the window too (the raised surface is the lighter, so check both).
  const linkColor =
    contrast(accentText, P.window) >= 4.5 ? accentText : accentOnSurface(A.main, P.window, mode);
  // The accent where it is a line or a mark: 3:1 on the lighter and the darker surface.
  const accentLine = accentOnSurface(accentOnSurface(A.main, P.raised, mode, 3), P.window, mode, 3);
  const ring = platform === 'windows' ? P.text : accentLine;
  const R = spec.radius;
  const isMac = platform === 'macos';
  const isWin = platform === 'windows';
  const isGnome = platform === 'linux';
  const fieldBg = isMac ? (mode === 'light' ? P.raised : P.window) : P.control;
  const tooltipDark = mode === 'light' ? '#2B2B2E' : '#4A4A4E';

  const components: Components<Theme> = {
    MuiCssBaseline: {
      styleOverrides: {
        ':root': { colorScheme: mode },
        html: {
          WebkitFontSmoothing: 'antialiased',
          textRendering: 'optimizeLegibility',
          // A window, not a page: nothing bounces or scrolls the whole app past its ends
          overscrollBehavior: 'none',
        },
        body: { backgroundColor: P.window, color: P.text },
        // The app's own controls act like a desktop app's: the arrow, never the hand, and no selecting a button's
        // label by dragging over it. Text you read (file names in the details, errors) stays selectable.
        [[
          'button',
          '[role="button"]',
          '[role="tab"]',
          '[role="menuitem"]',
          '[role="option"]',
          'nav',
          'header',
          'footer',
          '.MuiListItemButton-root',
        ].join(', ')]: { cursor: 'default', userSelect: 'none' },
        // A field in a toolbar is still a field: what you type in it can be selected
        'input, textarea, [contenteditable]': { userSelect: 'text' },
        // The desktop window is dragged by its top row (`utils/windowFrame.ts`): what can be
        // clicked there is not part of the handle.
        [[
          'button',
          'a',
          'input',
          'textarea',
          'select',
          'label',
          '[role="button"]',
          '[role="tab"]',
          '[role="slider"]',
          '[role="combobox"]',
          // A dialog's own box, not its backdrop: the top edge still moves the window while one is open.
          '.MuiDialog-paper',
          '.MuiPopover-root',
          '.MuiPopper-root',
          '.MuiSnackbar-root',
        ].join(', ')]: { WebkitAppRegion: 'no-drag' },
        '*': {
          scrollbarWidth: 'thin',
          scrollbarColor: `${withAlpha(P.textSecondary, 0.5)} transparent`,
        },
        '::selection': { backgroundColor: withAlpha(A.main, 0.35) },
        ':focus-visible': {
          outline: `2px solid ${ring}`,
          outlineOffset: isMac ? 1 : 2,
        },
        // MUI draws its own focus for text fields and ripples; the field's border takes the accent instead.
        '.MuiInputBase-input:focus-visible, .MuiSelect-select:focus-visible': { outline: 'none' },
        code: { fontFamily: spec.mono },
        ...SYSTEM_COLORS,
      },
    },
    MuiButtonBase: {
      defaultProps: { disableRipple: true },
      // MUI's own rule says pointer; a desktop app's controls take the arrow
      styleOverrides: { root: { cursor: 'default' } },
    },
    MuiButton: {
      defaultProps: { variant: 'contained', disableElevation: true, disableRipple: true },
      styleOverrides: {
        root: {
          textTransform: 'none',
          borderRadius: R.control,
          fontWeight: 500,
          letterSpacing: 0,
          minHeight: spec.height.medium,
          padding: '0 14px',
          lineHeight: 1.25,
          transition: 'background-color 120ms, border-color 120ms, box-shadow 120ms',
          '&.Mui-disabled': { color: P.textDisabled },
        },
        sizeSmall: { minHeight: spec.height.small, padding: '0 10px', fontSize: '0.8125rem' },
        sizeLarge: { minHeight: spec.height.medium + 8, padding: '0 20px', fontSize: '0.9375rem' },
        contained: {
          boxShadow: isMac ? `0 0.5px 1px ${withAlpha(P.text, 0.3)}` : 'none',
          '&.MuiButton-colorPrimary': {
            backgroundColor: A.main,
            color: A.contrastText,
            '&:hover': { backgroundColor: A.hover },
            '&:active': { backgroundColor: A.pressed },
          },
          '&.Mui-disabled': {
            backgroundColor: P.selected,
            color: P.textDisabled,
            boxShadow: 'none',
          },
        },
        // The standard button of each platform: neutral, so the one accent button on a screen reads as the action.
        outlined: {
          // GNOME's buttons are a wash of the text colour, so they show on the sidebar as well as on a card.
          backgroundColor: isGnome ? withAlpha(P.text, 0.09) : P.control,
          color: P.text,
          border: isGnome ? '1px solid transparent' : `1px solid ${P.divider}`,
          borderBottomColor: isWin ? withAlpha(P.text, mode === 'light' ? 0.22 : 0.12) : undefined,
          boxShadow: isMac ? shadows(platform, mode, P.shadow)[1] : 'none',
          '&:hover': {
            backgroundColor: isGnome ? withAlpha(P.text, 0.14) : P.controlHover,
            borderColor: isGnome ? 'transparent' : P.divider,
          },
          '&.MuiButton-colorError': { color: P.error },
          '&.Mui-disabled': { borderColor: P.divider, backgroundColor: 'transparent' },
        },
        text: {
          '&.MuiButton-colorPrimary': { color: linkColor },
          '&:hover': { backgroundColor: P.hover },
        },
      },
    },
    MuiIconButton: {
      styleOverrides: {
        root: {
          borderRadius: R.control,
          color: P.textSecondary,
          '&:hover': { backgroundColor: P.hover },
        },
        colorInherit: { color: 'inherit' },
      },
    },
    MuiToggleButton: {
      styleOverrides: {
        root: {
          textTransform: 'none',
          borderColor: P.divider,
          color: P.textSecondary,
          borderRadius: R.control,
          '&.Mui-selected': {
            backgroundColor: withAlpha(A.main, 0.16),
            color: linkColor,
            '&:hover': { backgroundColor: withAlpha(A.main, 0.22) },
          },
        },
      },
    },
    MuiTypography: {
      styleOverrides: {
        root: { variants: [{ props: { color: 'primary' }, style: { color: linkColor } }] },
      },
    },
    MuiPaper: { styleOverrides: { root: { backgroundImage: 'none' } } },
    MuiCard: {
      defaultProps: { elevation: 0 },
      styleOverrides: {
        root: {
          borderRadius: R.card,
          border: `1px solid ${P.divider}`,
          boxShadow: shadows(platform, mode, P.shadow)[1],
        },
      },
    },
    MuiDialog: {
      styleOverrides: {
        paper: {
          borderRadius: R.dialog,
          border: isWin ? `1px solid ${P.divider}` : 'none',
          boxShadow: shadows(platform, mode, P.shadow)[24],
        },
      },
    },
    MuiDialogTitle: {
      styleOverrides: {
        root: { fontSize: '1.0625rem', fontWeight: spec.heading, padding: '20px 24px 12px' },
      },
    },
    MuiDialogActions: {
      styleOverrides: {
        root: {
          padding: '12px 24px 20px',
          gap: 8,
          '& > :not(style) ~ :not(style)': { marginLeft: 0 },
        },
      },
    },
    MuiBackdrop: {
      styleOverrides: {
        root: {
          // Not a menu's or a select's backdrop: those are invisible.
          '&:not(.MuiBackdrop-invisible)': {
            backgroundColor: mode === 'light' ? 'rgba(0, 0, 0, 0.32)' : 'rgba(0, 0, 0, 0.5)',
          },
        },
      },
    },
    MuiMenu: {
      styleOverrides: {
        paper: {
          borderRadius: R.menu,
          border: `1px solid ${P.divider}`,
          boxShadow: shadows(platform, mode, P.shadow)[8],
          ...(isMac
            ? {
                backgroundColor: withAlpha(P.raised, 0.82),
                backdropFilter: 'blur(30px) saturate(180%)',
              }
            : {}),
        },
        list: { padding: 4 },
      },
    },
    MuiPopover: {
      styleOverrides: {
        paper: { borderRadius: R.menu, boxShadow: shadows(platform, mode, P.shadow)[8] },
      },
    },
    MuiMenuItem: {
      styleOverrides: {
        root: {
          minHeight: spec.height.medium - 2,
          borderRadius: isMac ? 5 : isWin ? 4 : 6,
          margin: isWin ? '1px 0' : 0,
          padding: '4px 10px',
          fontSize: '0.875rem',
          '&:hover': isMac
            ? {
                backgroundColor: A.main,
                color: A.contrastText,
                '& .MuiListItemIcon-root': { color: 'inherit' },
              }
            : { backgroundColor: P.hover },
          '&.Mui-selected': { backgroundColor: P.selected },
          '&.Mui-focusVisible': isMac
            ? { backgroundColor: A.main, color: A.contrastText }
            : { backgroundColor: P.selected },
        },
      },
    },
    MuiDivider: { styleOverrides: { root: { borderColor: P.divider } } },
    MuiLink: {
      defaultProps: { underline: isWin ? 'always' : 'hover' },
      styleOverrides: {
        root: { color: linkColor, textDecorationColor: withAlpha(linkColor, 0.5) },
      },
    },
    MuiChip: {
      styleOverrides: {
        root: {
          borderRadius: R.chip,
          fontWeight: 500,
          height: 24,
          fontSize: '0.8125rem',
          // Variants, not `.MuiChip-colorDefault` selectors: two classes would beat a chip's own `sx`
          // colour, and a tag chip is filled with its tag's colour.
          variants: [
            {
              props: { variant: 'filled', color: 'default' },
              style: { backgroundColor: P.control, color: P.text },
            },
            {
              props: { variant: 'filled', color: 'secondary' },
              style: { backgroundColor: P.selected, color: P.text },
            },
          ],
        },
        sizeSmall: { height: 20, fontSize: '0.75rem' },
        outlined: {
          '&.MuiChip-colorDefault': { borderColor: P.divider },
          '&.MuiChip-colorPrimary': { color: linkColor, borderColor: withAlpha(A.main, 0.5) },
        },
      },
    },
    MuiAvatar: { styleOverrides: { root: { backgroundColor: A.main, color: A.contrastText } } },
    MuiToolbar: { styleOverrides: { root: { gap: 4 } } },
    MuiDrawer: {
      styleOverrides: {
        paper: {
          backgroundColor: P.sidebar,
          backgroundImage: 'none',
          borderColor: P.divider,
        },
      },
    },
    MuiListSubheader: {
      styleOverrides: {
        root: {
          backgroundColor: 'transparent',
          color: P.textSecondary,
          fontSize: '0.75rem',
          fontWeight: 600,
          lineHeight: '32px',
          ...(isMac ? { paddingLeft: 20 } : {}),
        },
      },
    },
    MuiListItemButton: {
      styleOverrides: {
        root: {
          borderRadius: isMac ? 6 : R.control,
          '&:hover': { backgroundColor: P.hover },
          '&.Mui-selected': isMac
            ? {
                backgroundColor: A.main,
                color: A.contrastText,
                '& .MuiListItemIcon-root': { color: A.contrastText },
                '&:hover': { backgroundColor: A.hover },
              }
            : {
                backgroundColor: P.selected,
                '&:hover': { backgroundColor: P.selected },
                ...(isWin
                  ? {
                      position: 'relative',
                      '&::before': {
                        content: '""',
                        position: 'absolute',
                        left: 0,
                        top: '25%',
                        bottom: '25%',
                        width: 3,
                        borderRadius: 2,
                        backgroundColor: A.main,
                      },
                    }
                  : {}),
                '& .MuiListItemIcon-root': { color: linkColor },
              },
        },
      },
    },
    MuiListItemIcon: { styleOverrides: { root: { color: P.textSecondary, minWidth: 36 } } },
    MuiTooltip: {
      defaultProps: { arrow: false },
      styleOverrides: {
        tooltip: isWin
          ? {
              backgroundColor: P.raised,
              color: P.text,
              border: `1px solid ${P.divider}`,
              borderRadius: R.control,
              boxShadow: shadows(platform, mode, P.shadow)[3],
              fontSize: '0.75rem',
            }
          : {
              backgroundColor: tooltipDark,
              color: '#FFFFFF',
              borderRadius: isMac ? 5 : 8,
              fontSize: '0.75rem',
            },
      },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          borderRadius: R.control,
          backgroundColor: fieldBg,
          fontSize: '0.875rem',
          '& .MuiOutlinedInput-notchedOutline': { borderColor: P.inputBorder, borderWidth: 1 },
          '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: P.text },
          '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
            borderColor: accentLine,
            borderWidth: 1,
          },
          '&.Mui-focused': isMac
            ? { boxShadow: `0 0 0 3px ${withAlpha(A.main, 0.35)}` }
            : isWin
              ? { boxShadow: `inset 0 -2px 0 ${accentLine}` }
              : { boxShadow: `0 0 0 2px ${withAlpha(A.main, 0.55)}` },
          '&.Mui-disabled': { backgroundColor: 'transparent' },
          '&.Mui-error .MuiOutlinedInput-notchedOutline': { borderColor: P.error },
        },
      },
    },
    // Small fields: a desktop form's density. MUI places the floating label for this padding.
    MuiTextField: { defaultProps: { size: 'small' } },
    MuiFormControl: { defaultProps: { size: 'small' } },
    MuiInputLabel: {
      styleOverrides: {
        root: {
          color: P.textSecondary,
          fontSize: '0.875rem',
          '&.Mui-focused': { color: linkColor },
          '&.Mui-error': { color: P.error },
        },
      },
    },
    MuiFormHelperText: { styleOverrides: { root: { color: P.textSecondary, marginLeft: 2 } } },
    MuiFormControlLabel: { styleOverrides: { label: { fontSize: '0.875rem' } } },
    MuiSelect: { styleOverrides: { icon: { color: P.textSecondary } } },
    MuiCheckbox: {
      styleOverrides: {
        root: {
          color: P.inputBorder,
          padding: 6,
          '&.Mui-checked, &.MuiCheckbox-indeterminate': { color: accentLine },
          '&:hover': { backgroundColor: P.hover },
        },
      },
    },
    MuiRadio: {
      styleOverrides: {
        root: { color: P.inputBorder, padding: 6, '&.Mui-checked': { color: accentLine } },
      },
    },
    MuiSwitch: {
      styleOverrides: {
        root: {
          width: isGnome ? 46 : 40,
          height: isGnome ? 26 : 22,
          padding: 0,
          margin: '6px 8px',
        },
        switchBase: {
          padding: isGnome ? 3 : 2,
          // Fluent's knob is dark on an empty track and takes the accent's text colour on a filled one.
          ...(isWin ? { '& .MuiSwitch-thumb': { backgroundColor: P.textSecondary } } : {}),
          '&.Mui-checked': {
            transform: `translateX(${isGnome ? 20 : 18}px)`,
            '& .MuiSwitch-thumb': { backgroundColor: isWin ? A.contrastText : '#FFFFFF' },
            '& + .MuiSwitch-track': { backgroundColor: A.main, opacity: 1, border: 'none' },
          },
          '&.Mui-disabled + .MuiSwitch-track': { opacity: 0.4 },
        },
        thumb: {
          width: isGnome ? 20 : 18,
          height: isGnome ? 20 : 18,
          boxShadow: `0 1px 3px ${withAlpha('#000000', 0.35)}`,
          backgroundColor: '#FFFFFF',
        },
        track: {
          borderRadius: 13,
          backgroundColor: isWin ? 'transparent' : P.inputBorder,
          border: isWin ? `1px solid ${P.inputBorder}` : 'none',
          opacity: 1,
          boxSizing: 'border-box',
        },
      },
    },
    MuiSlider: {
      styleOverrides: {
        root: { height: 4 },
        rail: { backgroundColor: P.inputBorder, opacity: 0.5 },
        track: { border: 'none' },
        thumb: {
          width: isWin ? 18 : 16,
          height: isWin ? 18 : 16,
          backgroundColor: isWin ? A.main : '#FFFFFF',
          border: isWin ? `4px solid ${P.raised}` : `1px solid ${withAlpha('#000000', 0.2)}`,
          boxShadow: `0 1px 3px ${withAlpha('#000000', 0.3)}`,
          '&:hover, &.Mui-focusVisible': { boxShadow: `0 0 0 6px ${withAlpha(A.main, 0.2)}` },
        },
      },
    },
    MuiLinearProgress: {
      styleOverrides: {
        root: { height: isWin ? 3 : 6, borderRadius: 3, backgroundColor: P.selected },
        bar: { borderRadius: 3 },
      },
    },
    MuiTabs: {
      styleOverrides: {
        indicator: { height: 3, borderRadius: 2 },
        root: { minHeight: spec.height.medium + 6 },
      },
    },
    MuiTab: {
      styleOverrides: {
        root: {
          textTransform: 'none',
          fontWeight: 500,
          minHeight: spec.height.medium + 6,
          color: P.textSecondary,
          '&.Mui-selected': { color: linkColor },
        },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: { borderColor: P.divider, 'tr:last-child &': { borderBottom: 'none' } },
        head: { color: P.textSecondary, fontWeight: 600, fontSize: '0.75rem' },
      },
    },
    MuiAlert: {
      styleOverrides: {
        root: {
          borderRadius: R.control + 2,
          alignItems: 'center',
          border: `1px solid ${P.divider}`,
        },
        standard: Object.fromEntries(
          (['error', 'warning', 'success', 'info'] as const).map((kind) => [
            `&.MuiAlert-color${kind[0].toUpperCase()}${kind.slice(1)}`,
            {
              backgroundColor: withAlpha(P[kind], 0.1),
              color: P.text,
              '& .MuiAlert-icon': { color: P[kind] },
            },
          ]),
        ),
      },
    },
    MuiSnackbarContent: { styleOverrides: { root: { borderRadius: R.control + 2 } } },
    MuiBreadcrumbs: { styleOverrides: { root: { fontSize: '0.875rem' } } },
    MuiCardActionArea: {
      styleOverrides: { root: { '&:hover .MuiCardActionArea-focusHighlight': { opacity: 0.04 } } },
    },
  };

  const options: ThemeOptions = {
    palette: {
      mode,
      primary: {
        main: A.main,
        light: A.hover,
        dark: A.pressed,
        contrastText: A.contrastText,
      },
      secondary: {
        main: P.textSecondary,
        contrastText: P.raised,
      },
      error: { main: P.error, contrastText: mode === 'light' ? '#FFFFFF' : '#000000' },
      warning: { main: P.warning, contrastText: mode === 'light' ? '#FFFFFF' : '#000000' },
      success: { main: P.success, contrastText: mode === 'light' ? '#FFFFFF' : '#000000' },
      info: { main: P.info, contrastText: mode === 'light' ? '#FFFFFF' : '#000000' },
      background: { default: P.window, paper: P.raised },
      text: {
        primary: P.text,
        secondary: P.textSecondary,
        disabled: P.textDisabled,
        accent: linkColor,
      },
      divider: P.divider,
      action: {
        active: P.textSecondary,
        hover: P.hover,
        selected: P.selected,
        disabled: P.textDisabled,
        disabledBackground: P.selected,
        focus: P.selected,
      },
    },
    typography: {
      fontFamily: spec.fonts,
      fontSize: 14,
      h1: { fontWeight: spec.heading },
      h2: { fontWeight: spec.heading },
      h3: { fontWeight: spec.heading },
      h4: { fontSize: '1.625rem', fontWeight: spec.heading, letterSpacing: isMac ? '-0.01em' : 0 },
      h5: {
        fontSize: '1.3125rem',
        fontWeight: spec.heading,
        letterSpacing: isMac ? '-0.005em' : 0,
      },
      h6: { fontSize: '1.0625rem', fontWeight: spec.heading },
      subtitle1: { fontWeight: 500 },
      body1: { fontSize: '0.9375rem' },
      body2: { fontSize: '0.8125rem' },
      button: { textTransform: 'none', fontWeight: 500 },
    },
    shape: { borderRadius: R.control },
    // Nothing slides or fades for someone whose system asks for less motion
    motion: { reducedMotion: 'system' },
    shadows: shadows(platform, mode, P.shadow),
    components,
  };
  return createTheme(options);
}
