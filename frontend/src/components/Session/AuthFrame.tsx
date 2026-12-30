// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect } from 'react';
import { Alert, Box, Card, CardContent, Stack, Typography } from '@mui/material';
import { useSessionStore } from '@/store/session';
import { SECRETS_IN_FILE } from './lockCopy';

/** The frame of the screens in front of the app: setup, unlock, recovery and the refusals. */
export default function AuthFrame({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const secretsInFile = useSessionStore((s) => s.secretsInFile);

  useEffect(() => {
    document.title = `${title} | ${import.meta.env.APP_NAME}`;
    // The window's title once the app itself is there
    return () => {
      document.title = import.meta.env.APP_NAME;
    };
  }, [title]);

  return (
    <Box
      component="main"
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100vh',
        gap: 2,
        p: 2,
        bgcolor: 'background.default',
        color: 'text.primary',
      }}
    >
      <Typography variant="h6" color="primary" sx={{ fontWeight: 700 }}>
        {import.meta.env.APP_NAME}
      </Typography>
      <Card sx={{ width: '100%', maxWidth: 440 }}>
        <CardContent>
          <Stack spacing={2}>
            <Typography variant="h5" component="h1">
              {title}
            </Typography>
            {children}
            {secretsInFile && <Alert severity="info">{SECRETS_IN_FILE}</Alert>}
          </Stack>
        </CardContent>
      </Card>
    </Box>
  );
}
