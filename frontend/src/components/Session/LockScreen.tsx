// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Button, Stack } from '@mui/material';
import { z } from 'zod';
import { useCountdown } from '@/hooks/useCountdown';
import { useSessionStore } from '@/store/session';
import { localFailure } from '@/utils/localErrors';
import AuthFrame from './AuthFrame';
import FormField from './FormField';
import RecoverScreen from './RecoverScreen';

const schema = z.object({ password: z.string().min(1, 'Enter your password.') });

type Values = z.infer<typeof schema>;

function UnlockForm({ onForgot }: { onForgot: () => void }) {
  const unlock = useSessionStore((s) => s.unlock);
  const start = useSessionStore((s) => s.start);
  const retryAfter = useSessionStore((s) => s.retryAfter);
  const [wait, setWait] = useCountdown(retryAfter);
  const [failure, setFailure] = useState<string | null>(null);
  const {
    control,
    handleSubmit,
    reset,
    formState: { isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { password: '' } });

  const submit = async ({ password }: Values) => {
    setFailure(null);
    try {
      await unlock(password);
    } catch (err) {
      const refused = localFailure(err);
      reset();
      if (refused.code === 'no_account') await start();
      else if (refused.retryAfter) setWait(refused.retryAfter);
      else setFailure(refused.message);
    }
  };

  return (
    <AuthFrame title="ImagePrep is locked">
      <Stack component="form" spacing={2} noValidate onSubmit={handleSubmit(submit)}>
        <FormField
          control={control}
          name="password"
          label="Password"
          autoComplete="current-password"
          autoFocus
        />
        {failure && <Alert severity="error">{failure}</Alert>}
        {wait > 0 && (
          <Alert severity="warning">Too many attempts. Try again in {wait} seconds.</Alert>
        )}
        <Button type="submit" variant="contained" disabled={isSubmitting || wait > 0}>
          Unlock
        </Button>
        <Button onClick={onForgot}>Forgot your password?</Button>
      </Stack>
    </AuthFrame>
  );
}

export default function LockScreen() {
  const [forgot, setForgot] = useState(false);
  return forgot ? (
    <RecoverScreen onBack={() => setForgot(false)} />
  ) : (
    <UnlockForm onForgot={() => setForgot(true)} />
  );
}
