// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material';
import type { z } from 'zod';
import { useCountdown } from '@/hooks/useCountdown';
import { localFailure } from '@/utils/localErrors';
import FormField from './FormField';

export interface DialogFormField {
  /** A key of the dialog's values. */
  name: string;
  label: string;
  type?: 'password' | 'number';
  autoComplete: string;
  helperText?: string;
}

/**
 * One security change: its fields, and the API's refusal under them. Mounted only while open, so
 * what was typed goes with it.
 */
export default function SecretDialog<T extends Record<string, string>>({
  title,
  intro,
  submitLabel,
  schema,
  defaults,
  fields,
  onSubmit,
  onClose,
}: {
  title: string;
  intro?: string;
  submitLabel: string;
  schema: z.ZodType<T, T>;
  defaults: T;
  fields: DialogFormField[];
  /** Send the change; a refusal is thrown and shown here. */
  onSubmit: (values: T) => Promise<void>;
  onClose: () => void;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [wait, setWait] = useCountdown();
  const {
    control,
    handleSubmit,
    formState: { isSubmitting },
  } = useForm<Record<string, string>>({
    resolver: zodResolver(schema as z.ZodType<Record<string, string>, Record<string, string>>),
    defaultValues: defaults as Record<string, string>,
  });

  const submit = async (values: Record<string, string>) => {
    setFailure(null);
    try {
      await onSubmit(values as T);
      onClose();
    } catch (err) {
      const refused = localFailure(err);
      if (refused.retryAfter) setWait(refused.retryAfter);
      else setFailure(refused.message);
    }
  };

  return (
    <Dialog open onClose={isSubmitting ? undefined : onClose} maxWidth="xs" fullWidth>
      <form noValidate onSubmit={handleSubmit(submit)}>
        <DialogTitle>{title}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {intro && <Typography variant="body2">{intro}</Typography>}
            {fields.map((field, index) => (
              <FormField<Record<string, string>>
                key={field.name}
                control={control}
                name={field.name}
                label={field.label}
                type={field.type}
                autoComplete={field.autoComplete}
                helperText={field.helperText}
                autoFocus={index === 0}
              />
            ))}
            {failure && <Alert severity="error">{failure}</Alert>}
            {wait > 0 && (
              <Alert severity="warning">Too many attempts. Try again in {wait} seconds.</Alert>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={isSubmitting || wait > 0}>
            {submitLabel}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
