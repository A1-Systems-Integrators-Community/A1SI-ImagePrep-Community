// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useState } from 'react';
import { Box, Button, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';

/**
 * A new recovery code, shown this once: the API keeps only its hash. It lives in the caller's
 * component state, never in a store, and goes when the user confirms they have saved it.
 */
export default function RecoveryCodeNotice({ code, onDone }: { code: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);

  return (
    <Stack spacing={2}>
      <Typography variant="body2">
        Write this recovery code down and keep it somewhere safe. It is the only way back in if you
        forget your password, and it won’t be shown again.
      </Typography>
      <Box
        component="output"
        aria-label="Recovery code"
        sx={{
          display: 'block',
          p: 2,
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          fontFamily: 'monospace',
          fontSize: '1.1rem',
          textAlign: 'center',
          userSelect: 'all',
          overflowWrap: 'anywhere',
        }}
      >
        {code}
      </Box>
      <FormControlLabel
        control={<Checkbox checked={saved} onChange={(e) => setSaved(e.target.checked)} />}
        label="I have saved my recovery code"
      />
      <Button variant="contained" disabled={!saved} onClick={onDone}>
        Continue
      </Button>
    </Stack>
  );
}
