// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Alert,
  Button,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  Radio,
  RadioGroup,
  Stack,
  Typography,
} from '@mui/material';
import { z } from 'zod';
import { setupAccount, type LocalSessionData } from '@/api/local';
import { useSessionStore } from '@/store/session';
import { localFailure } from '@/utils/localErrors';
import AuthFrame from './AuthFrame';
import FormField from './FormField';
import { PRIVACY_SCREEN } from './lockCopy';
import { MISMATCH, newPassword } from './passwordRules';
import RecoveryCodeNotice from './RecoveryCodeNotice';

const schema = z
  .object({
    name: z.string().max(100, 'Use at most 100 characters.'),
    // Neither is preselected: going without a password is said, not defaulted.
    protection: z.enum(['', 'password', 'none']),
    password: z.string(),
    confirm: z.string(),
  })
  .superRefine((values, ctx) => {
    if (values.protection === '') {
      ctx.addIssue({ code: 'custom', path: ['protection'], message: 'Choose one.' });
      return;
    }
    if (values.protection === 'none') return;
    const checked = newPassword.safeParse(values.password);
    if (!checked.success) {
      ctx.addIssue({
        code: 'custom',
        path: ['password'],
        message: checked.error.issues[0].message,
      });
    }
    if (values.password !== values.confirm) {
      ctx.addIssue({ code: 'custom', path: ['confirm'], message: MISMATCH });
    }
  });

type Values = z.infer<typeof schema>;

/** First run: a password or, said explicitly, none. */
export default function SetupScreen() {
  const enter = useSessionStore((s) => s.enter);
  const start = useSessionStore((s) => s.start);
  const [failure, setFailure] = useState<string | null>(null);
  // The new account's session waits here while its recovery code is on screen.
  const [created, setCreated] = useState<{ session: LocalSessionData; code: string } | null>(null);
  const {
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', protection: '', password: '', confirm: '' },
  });
  const protection = useWatch({ control, name: 'protection' });

  const submit = async ({ name, protection: choice, password }: Values) => {
    setFailure(null);
    const protectedByPassword = choice === 'password';
    try {
      const { data } = await setupAccount({
        password_protected: protectedByPassword,
        ...(protectedByPassword ? { password } : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
      });
      if (data.recovery_code) {
        setCreated({ session: data.session, code: data.recovery_code });
      } else {
        enter(data.session, protectedByPassword);
      }
    } catch (err) {
      const refused = localFailure(err);
      // Set up already (another window): go to its unlock screen.
      if (refused.code === 'account_exists') await start();
      else setFailure(refused.message);
    }
  };

  if (created) {
    return (
      <AuthFrame title="Save your recovery code">
        <RecoveryCodeNotice code={created.code} onDone={() => enter(created.session, true)} />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="Set up ImagePrep">
      <Stack component="form" spacing={2} noValidate onSubmit={handleSubmit(submit)}>
        <FormField
          control={control}
          name="name"
          type="text"
          label="Your name (optional)"
          autoComplete="name"
        />
        <Controller
          control={control}
          name="protection"
          render={({ field }) => (
            <FormControl error={Boolean(errors.protection)}>
              <FormLabel id="protection-label">Lock the app with a password?</FormLabel>
              <RadioGroup {...field} aria-labelledby="protection-label">
                <FormControlLabel value="password" control={<Radio />} label="Use a password" />
                <FormControlLabel value="none" control={<Radio />} label="No password" />
              </RadioGroup>
              {errors.protection && <FormHelperText>{errors.protection.message}</FormHelperText>}
            </FormControl>
          )}
        />
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {PRIVACY_SCREEN}
        </Typography>
        {protection === 'password' && (
          <>
            <FormField
              control={control}
              name="password"
              label="Password"
              autoComplete="new-password"
            />
            <FormField
              control={control}
              name="confirm"
              label="Confirm password"
              autoComplete="new-password"
            />
          </>
        )}
        {failure && <Alert severity="error">{failure}</Alert>}
        <Button type="submit" variant="contained" disabled={isSubmitting}>
          Create
        </Button>
      </Stack>
    </AuthFrame>
  );
}
