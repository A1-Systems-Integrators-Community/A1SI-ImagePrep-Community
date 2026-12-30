// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
} from '@mui/material';

interface RenameDialogProps {
  open: boolean;
  currentName: string;
  onConfirm: (newName: string) => void;
  onCancel: () => void;
  /** Dialog title; images by default, so a folder passes its own. */
  title?: string;
  /** Field label, also used in the empty-name error. */
  fieldLabel?: string;
}

export default function RenameDialog({
  open,
  currentName,
  onConfirm,
  onCancel,
  title = 'Rename Image',
  fieldLabel = 'Filename',
}: RenameDialogProps) {
  const [name, setName] = useState(currentName);
  const [syncKey, setSyncKey] = useState(`${open}:${currentName}`);

  // Reset to the current name whenever the dialog opens or the target name
  // changes. Render-phase state sync (react.dev "You Might Not Need an
  // Effect") preserves the prior [open, currentName] effect behavior without a
  // cascading-render setState-in-useEffect.
  const nextSyncKey = `${open}:${currentName}`;
  if (nextSyncKey !== syncKey) {
    setSyncKey(nextSyncKey);
    if (open) setName(currentName);
  }

  const isValid = name.trim().length > 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isValid) onConfirm(name.trim());
  };

  return (
    <Dialog open={open} onClose={onCancel} maxWidth="xs" fullWidth>
      <form onSubmit={handleSubmit}>
        <DialogTitle>{title}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            label={fieldLabel}
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={!isValid && name !== currentName}
            helperText={!isValid && name !== currentName ? `${fieldLabel} cannot be empty` : ''}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="contained" disabled={!isValid}>
            Rename
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
