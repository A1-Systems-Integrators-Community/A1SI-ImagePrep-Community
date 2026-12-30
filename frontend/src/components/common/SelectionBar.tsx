// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import { STATUSBAR_HEIGHT } from '@/utils/windowFrame';

/**
 * What can be done with the selection: how many, then the actions on them, in a bar that floats above the status
 * bar while something is selected. It sits at the end of the page's content and pins to the window's foot, so
 * appearing never moves what is above it (the first click of a double click would otherwise move the second's
 * target).
 */
export default function SelectionBar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box
      role="group"
      aria-label="Selection"
      sx={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 1,
        position: 'sticky',
        bottom: STATUSBAR_HEIGHT + 12,
        zIndex: (t) => t.zIndex.appBar - 1,
        width: 'fit-content',
        maxWidth: '100%',
        mx: 'auto',
        mt: 2,
        boxShadow: 3,
        px: 1.5,
        py: 0.75,
        borderRadius: 1,
        border: 1,
        borderColor: 'divider',
        bgcolor: 'background.paper',
      }}
    >
      <Typography variant="body2" sx={{ fontWeight: 600, mr: 1 }}>
        {label}
      </Typography>
      {children}
    </Box>
  );
}
