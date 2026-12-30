// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Box, CircularProgress, Stack, Typography } from '@mui/material';
import { useAfter } from '@/hooks/useAfter';
import { useEngineStore } from '@/store/engine';
import type { EngineState } from '@/utils/desktopShell';

const STEPS = {
  opening: 'Opening your library…',
  waiting: 'Waiting for ImagePrep to finish closing…',
  checking: 'Checking your library…',
  backing_up: 'Backing up your library…',
  upgrading: 'Updating your library for this version. Please leave ImagePrep open…',
} as const;

function words(state: EngineState): string {
  if (state.status === 'opening') return STEPS[state.step];
  // Main's dialog in front of the window has the reason and the choices
  if (state.status === 'stopped') return 'Your library is not open.';
  return STEPS.opening;
}

/** While the library opens. A start that is over in a moment shows no words, only that something is coming. */
export default function Opening() {
  const state = useEngineStore((s) => s.state);
  const speak = useAfter(true, 500);
  const long = useAfter(state.status === 'opening', 15_000);
  return (
    <Box
      component="main"
      sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}
    >
      <Stack spacing={2} sx={{ alignItems: 'center', textAlign: 'center', px: 4 }}>
        {state.status !== 'stopped' && <CircularProgress aria-label="Loading" />}
        <Typography role="status" sx={{ minHeight: '1.5em' }}>
          {speak && words(state)}
        </Typography>
        {long && (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            A large library or a slow disk can take a few minutes.
          </Typography>
        )}
      </Stack>
    </Box>
  );
}
