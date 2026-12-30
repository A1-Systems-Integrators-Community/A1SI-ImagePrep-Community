// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState } from 'react';
import { Alert, Box, Button, Dialog, DialogContent, DialogTitle, Typography } from '@mui/material';
import { z } from 'zod';
import {
  changePassword,
  getLocalSettings,
  newRecoveryCode,
  saveLocalSettings,
  type LocalSettings,
} from '@/api/local';
import { useNotificationsStore } from '@/store/notifications';
import { dropSignedLinks } from '@/store/reset';
import { useSessionStore } from '@/store/session';
import { PRIVACY_SCREEN, SECRETS_IN_FILE } from './lockCopy';
import { MISMATCH, newPassword } from './passwordRules';
import RecoveryCodeNotice from './RecoveryCodeNotice';
import SecretDialog, { type DialogFormField } from './SecretDialog';

export const IDLE_MIN = 1;
export const IDLE_MAX = 240;
const IDLE_DEFAULT = 15;

const current = z.string().min(1, 'Enter your current password.');
const matches = (v: { password: string; confirm: string }) => v.password === v.confirm;
const mismatch = { path: ['confirm'], message: MISMATCH };

const setSchema = z
  .object({ password: newPassword, confirm: z.string() })
  .refine(matches, mismatch);
const changeSchema = z
  .object({ current, password: newPassword, confirm: z.string() })
  .refine(matches, mismatch);
const currentSchema = z.object({ current });
const idleSchema = z.object({
  current,
  minutes: z
    .string()
    .refine(
      (v) => /^\d+$/.test(v.trim()) && Number(v) >= IDLE_MIN && Number(v) <= IDLE_MAX,
      `Enter a whole number of minutes, ${IDLE_MIN} to ${IDLE_MAX}.`,
    ),
});

type Action = 'set' | 'change' | 'remove' | 'code' | 'idle';

const CURRENT_FIELD = {
  name: 'current',
  label: 'Current password',
  autoComplete: 'current-password',
} as const;

const NEW_FIELDS: DialogFormField[] = [
  { name: 'password', label: 'New password', autoComplete: 'new-password' },
  { name: 'confirm', label: 'Confirm new password', autoComplete: 'new-password' },
];

/** The local account's password, recovery code and auto-lock. */
export default function SecuritySettings() {
  const passwordProtected = useSessionStore((s) => s.passwordProtected);
  const secretsInFile = useSessionStore((s) => s.secretsInFile);
  const applySettings = useSessionStore((s) => s.applySettings);
  const lock = useSessionStore((s) => s.lock);
  const addToast = useNotificationsStore((s) => s.addToast);

  const [idleMinutes, setIdleMinutes] = useState<number | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  // A new recovery code, shown once and kept nowhere else.
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getLocalSettings()
      .then(({ data }) => {
        if (!cancelled) setIdleMinutes(data.idle_minutes);
      })
      .catch(() => {
        // The API client locks on an ended session; otherwise the default is shown.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const apply = (settings: LocalSettings) => {
    setIdleMinutes(settings.idle_minutes);
    applySettings(settings);
  };

  /** Send a password change; the API ends every other session and re-signs file links. */
  const sendPassword = async (
    body: { current_password?: string; new_password: string | null },
    done: string,
  ) => {
    const { data } = await changePassword(body);
    if (data.recovery_code) setRecoveryCode(data.recovery_code);
    apply({
      password_protected: data.password_protected,
      idle_minutes: idleMinutes ?? IDLE_DEFAULT,
    });
    dropSignedLinks();
    addToast({ message: done, severity: 'success' });
  };

  const close = () => setAction(null);

  return (
    <Box>
      <Typography variant="h6" component="h2" gutterBottom>
        Security
      </Typography>
      <Typography variant="body2" sx={{ mb: 1 }}>
        {passwordProtected
          ? `A password locks the app. It also locks after ${idleMinutes ?? IDLE_DEFAULT} minutes without input.`
          : 'No password: anyone using this computer account can open ImagePrep.'}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
        {PRIVACY_SCREEN}
      </Typography>
      {secretsInFile && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {SECRETS_IN_FILE}
        </Alert>
      )}
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        {passwordProtected ? (
          <>
            <Button variant="contained" onClick={() => void lock()}>
              Lock now
            </Button>
            <Button variant="outlined" onClick={() => setAction('change')}>
              Change password
            </Button>
            <Button variant="outlined" onClick={() => setAction('idle')}>
              Auto-lock
            </Button>
            <Button variant="outlined" onClick={() => setAction('code')}>
              New recovery code
            </Button>
            <Button variant="outlined" color="error" onClick={() => setAction('remove')}>
              Remove password
            </Button>
          </>
        ) : (
          <Button variant="outlined" onClick={() => setAction('set')}>
            Set a password
          </Button>
        )}
      </Box>

      {action === 'set' && (
        <SecretDialog
          title="Set a password"
          intro="You get a recovery code, the only way back in if you forget the password."
          submitLabel="Set password"
          schema={setSchema}
          defaults={{ password: '', confirm: '' }}
          fields={NEW_FIELDS}
          onSubmit={({ password }) => sendPassword({ new_password: password }, 'Password set')}
          onClose={close}
        />
      )}
      {action === 'change' && (
        <SecretDialog
          title="Change password"
          submitLabel="Change password"
          schema={changeSchema}
          defaults={{ current: '', password: '', confirm: '' }}
          fields={[CURRENT_FIELD, ...NEW_FIELDS]}
          onSubmit={({ current: old, password }) =>
            sendPassword({ current_password: old, new_password: password }, 'Password changed')
          }
          onClose={close}
        />
      )}
      {action === 'remove' && (
        <SecretDialog
          title="Remove password"
          intro="Without a password, ImagePrep opens without asking and never locks. The recovery code stops working."
          submitLabel="Remove password"
          schema={currentSchema}
          defaults={{ current: '' }}
          fields={[CURRENT_FIELD]}
          onSubmit={({ current: old }) =>
            sendPassword({ current_password: old, new_password: null }, 'Password removed')
          }
          onClose={close}
        />
      )}
      {action === 'code' && (
        <SecretDialog
          title="New recovery code"
          intro="The code you have now stops working."
          submitLabel="Make a new code"
          schema={currentSchema}
          defaults={{ current: '' }}
          fields={[CURRENT_FIELD]}
          onSubmit={async ({ current: old }) => {
            const { data } = await newRecoveryCode(old);
            setRecoveryCode(data.recovery_code);
          }}
          onClose={close}
        />
      )}
      {action === 'idle' && (
        <SecretDialog
          title="Auto-lock"
          submitLabel="Save"
          schema={idleSchema}
          defaults={{ current: '', minutes: String(idleMinutes ?? IDLE_DEFAULT) }}
          fields={[
            {
              name: 'minutes',
              label: 'Minutes without input',
              type: 'number',
              autoComplete: 'off',
            },
            CURRENT_FIELD,
          ]}
          onSubmit={async ({ current: old, minutes }) => {
            const { data } = await saveLocalSettings({
              current_password: old,
              idle_minutes: Number(minutes),
            });
            apply(data);
            addToast({ message: 'Auto-lock saved', severity: 'success' });
          }}
          onClose={close}
        />
      )}

      {/* No onClose: it goes only once the code is confirmed saved */}
      {recoveryCode && (
        <Dialog open maxWidth="xs" fullWidth>
          <DialogTitle>Save your recovery code</DialogTitle>
          <DialogContent>
            <RecoveryCodeNotice code={recoveryCode} onDone={() => setRecoveryCode(null)} />
          </DialogContent>
        </Dialog>
      )}
    </Box>
  );
}
