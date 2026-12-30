// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';

/** A sidebar section's title, with an action (the "+" that makes a new one) at its end. */
export function SidebarHeading({ label, action }: { label: string; action?: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', pl: 2, pr: 1.5, minHeight: 32 }}>
      <Typography
        variant="caption"
        component="h2"
        sx={{ flexGrow: 1, fontWeight: 600, color: 'text.secondary' }}
      >
        {label}
      </Typography>
      {action}
    </Box>
  );
}
