// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { Button, Typography } from '@mui/material';
import { getMe } from '@/api/endpoints';
import { useIdleLock } from '@/hooks/useIdleLock';
import { useAuthStore } from '@/store/auth';
import { useSessionStore } from '@/store/session';
import AuthFrame from './Session/AuthFrame';
import LockScreen from './Session/LockScreen';
import Opening from './Session/Opening';
import SetupScreen from './Session/SetupScreen';

/** The app itself, once the session is open: load the profile, then show the pages. */
function OpenApp() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const idleMinutes = useSessionStore((s) => s.idleMinutes);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useIdleLock(idleMinutes);

  useEffect(() => {
    if (user) return;
    let cancelled = false;
    getMe()
      .then(({ data }) => {
        if (!cancelled) setUser(data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [user, setUser, attempt]);

  if (user) return <Outlet />;
  if (!failed) return <Opening />;
  return (
    <AuthFrame title="Failed to load your profile">
      <Button
        variant="contained"
        onClick={() => {
          setFailed(false);
          setAttempt((n) => n + 1);
        }}
      >
        Retry
      </Button>
    </AuthFrame>
  );
}

/**
 * Everything behind the local account. It keeps the URL, so unlocking shows the page that was
 * there.
 */
export default function SessionGate() {
  const phase = useSessionStore((s) => s.phase);
  const start = useSessionStore((s) => s.start);
  const failure = useSessionStore((s) => s.failure);

  useEffect(() => {
    if (useSessionStore.getState().phase === 'loading') void start();
  }, [start]);

  switch (phase) {
    case 'open':
      return <OpenApp />;
    case 'setup':
      return <SetupScreen />;
    case 'locked':
      return <LockScreen />;
    case 'refused':
      return (
        <AuthFrame title="Open ImagePrep from the desktop app">
          <Typography variant="body2">
            This page can’t reach your library on its own. Open ImagePrep from the desktop app.
          </Typography>
        </AuthFrame>
      );
    case 'failed':
      return (
        <AuthFrame title="Your library could not be opened">
          <Typography variant="body2">{failure}</Typography>
          <Button variant="contained" onClick={() => void start()}>
            Try again
          </Button>
        </AuthFrame>
      );
    default:
      return <Opening />;
  }
}
