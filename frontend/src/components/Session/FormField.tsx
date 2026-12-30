// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Controller, type Control, type FieldPath, type FieldValues } from 'react-hook-form';
import { TextField } from '@mui/material';

/** A text field of a React Hook Form, with its message under it. */
export default function FormField<T extends FieldValues>({
  control,
  name,
  label,
  type = 'password',
  autoComplete,
  autoFocus,
  helperText,
}: {
  control: Control<T>;
  name: FieldPath<T>;
  label: string;
  type?: 'password' | 'text' | 'number';
  autoComplete: string;
  autoFocus?: boolean;
  helperText?: string;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextField
          {...field}
          inputRef={field.ref}
          type={type}
          label={label}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          error={Boolean(fieldState.error)}
          helperText={fieldState.error?.message ?? helperText}
          fullWidth
        />
      )}
    />
  );
}
