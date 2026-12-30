// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Box } from '@mui/material';
import { TITLEBAR_HEIGHT } from '@/utils/windowFrame';

/**
 * Lets the window be dragged by its top edge on every screen, the ones without a toolbar (sign-in,
 * errors) too. It only marks the area: clicks pass through, and controls are `no-drag` in the
 * theme's baseline styles. Chromium applies `drag` and `no-drag` in document order and the later one
 * wins, so this stays the first thing `App` renders.
 */
export default function DragStrip() {
  return (
    <Box
      aria-hidden
      data-testid="drag-strip"
      sx={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        height: TITLEBAR_HEIGHT,
        pointerEvents: 'none',
        WebkitAppRegion: 'drag',
      }}
    />
  );
}
