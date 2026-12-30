// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect } from 'react';
import { CircularProgress, Paper, Typography } from '@mui/material';
import { useAfter } from '@/hooks/useAfter';
import { followEngine, useEngineStore } from '@/store/engine';
import { useSessionStore } from '@/store/session';
import { STATUSBAR_HEIGHT } from '@/utils/windowFrame';

/**
 * A line in the corner while the engine is replaced or busy for longer than a moment. Nothing has failed: what the page
 * asked for waits and goes on. Before the library is open, `Opening` says it.
 */
export default function EngineNotice() {
  const status = useEngineStore((s) => s.state.status);
  const opening = useSessionStore((s) => s.phase === 'loading');
  const shown = useAfter((status === 'restarting' || status === 'busy') && !opening, 1500);

  useEffect(() => followEngine(), []);

  if (!shown) return null;
  return (
    <Paper
      elevation={6}
      sx={{
        position: 'fixed',
        left: '50%',
        transform: 'translateX(-50%)',
        bottom: STATUSBAR_HEIGHT + 16,
        display: 'flex',
        alignItems: 'center',
        gap: 1.5,
        px: 2,
        py: 1,
        zIndex: (t) => t.zIndex.snackbar,
      }}
    >
      <CircularProgress size={18} aria-hidden />
      <Typography variant="body2" role="status">
        {status === 'busy'
          ? 'ImagePrep is busy. What you asked for goes on in a moment.'
          : 'One moment: ImagePrep is picking up where it left off.'}
      </Typography>
    </Paper>
  );
}
