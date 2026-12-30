// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { z } from 'zod';
import { recoverAccount, type LocalSessionData } from '@/api/local';
import { useCountdown } from '@/hooks/useCountdown';
import { lockDone, useSessionStore } from '@/store/session';
import { localFailure } from '@/utils/localErrors';
import AuthFrame from './AuthFrame';
import FormField from './FormField';
import { MISMATCH, newPassword } from './passwordRules';
import RecoveryCodeNotice from './RecoveryCodeNotice';

const schema = z
  .object({
    code: z.string().min(1, 'Enter your recovery code.'),
    password: newPassword,
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: MISMATCH });

type Values = z.infer<typeof schema>;

/** Forgot password: the recovery code and a new password. The code is replaced. */
export default function RecoverScreen({ onBack }: { onBack: () => void }) {
  const enter = useSessionStore((s) => s.enter);
  const retryAfter = useSessionStore((s) => s.retryAfter);
  const [wait, setWait] = useCountdown(retryAfter);
  const [failure, setFailure] = useState<string | null>(null);
  const [recovered, setRecovered] = useState<{ session: LocalSessionData; code: string } | null>(
    null,
  );
  const {
    control,
    handleSubmit,
    formState: { isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { code: '', password: '', confirm: '' },
  });

  const submit = async ({ code, password }: Values) => {
    setFailure(null);
    try {
      await lockDone();
      const { data } = await recoverAccount({ recovery_code: code, new_password: password });
      setRecovered({ session: data.session, code: data.recovery_code });
    } catch (err) {
      const refused = localFailure(err);
      if (refused.retryAfter) setWait(refused.retryAfter);
      else setFailure(refused.message);
    }
  };

  if (recovered) {
    return (
      <AuthFrame title="Save your new recovery code">
        <RecoveryCodeNotice code={recovered.code} onDone={() => enter(recovered.session, true)} />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="Reset your password">
      <Stack component="form" spacing={2} noValidate onSubmit={handleSubmit(submit)}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Enter the recovery code you saved and choose a new password. You get a new recovery code.
        </Typography>
        <FormField
          control={control}
          name="code"
          type="text"
          label="Recovery code"
          autoComplete="off"
          autoFocus
        />
        <FormField
          control={control}
          name="password"
          label="New password"
          autoComplete="new-password"
        />
        <FormField
          control={control}
          name="confirm"
          label="Confirm new password"
          autoComplete="new-password"
        />
        {failure && <Alert severity="error">{failure}</Alert>}
        {wait > 0 && (
          <Alert severity="warning">Too many attempts. Try again in {wait} seconds.</Alert>
        )}
        <Button type="submit" variant="contained" disabled={isSubmitting || wait > 0}>
          Reset password
        </Button>
        <Button onClick={onBack}>Back to unlock</Button>
      </Stack>
    </AuthFrame>
  );
}
