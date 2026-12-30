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

interface NewFolderDialogProps {
  open: boolean;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}

export default function NewFolderDialog({ open, onConfirm, onCancel }: NewFolderDialogProps) {
  const [name, setName] = useState('');
  const [wasOpen, setWasOpen] = useState(open);

  // Clear the field each time the dialog transitions to open. Render-phase
  // state sync (react.dev "You Might Not Need an Effect") avoids the cascading
  // render that a setState-in-useEffect would cause.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setName('');
  }

  const isValid = name.trim().length > 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isValid) onConfirm(name.trim());
  };

  return (
    <Dialog open={open} onClose={onCancel} maxWidth="xs" fullWidth>
      <form onSubmit={handleSubmit}>
        <DialogTitle>New Folder</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            label="Folder Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="contained" disabled={!isValid}>
            Create
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
