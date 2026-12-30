// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from '@mui/material';

// Tag colours are data (the colour a tag is saved with), not styling; each has a name for its swatch.
const PRESET_COLORS = [
  { value: '#EF4444', name: 'Red' },
  { value: '#F97316', name: 'Orange' },
  { value: '#EAB308', name: 'Yellow' },
  { value: '#22C55E', name: 'Green' },
  { value: '#14B8A6', name: 'Teal' },
  { value: '#3B82F6', name: 'Blue' },
  { value: '#6366F1', name: 'Indigo' },
  { value: '#A855F7', name: 'Purple' },
  { value: '#EC4899', name: 'Pink' },
  { value: '#6B7280', name: 'Grey' },
  { value: '#1C3856', name: 'Navy' },
  { value: '#067ABF', name: 'Ocean' },
];
const DEFAULT_COLOR = PRESET_COLORS[9].value; // grey

interface TagCreateDialogProps {
  open: boolean;
  initialName?: string;
  onConfirm: (name: string, color: string) => void;
  onCancel: () => void;
}

export default function TagCreateDialog({
  open,
  initialName = '',
  onConfirm,
  onCancel,
}: TagCreateDialogProps) {
  const [name, setName] = useState(initialName);
  const [color, setColor] = useState(DEFAULT_COLOR);

  const handleOpen = () => {
    setName(initialName);
    setColor(DEFAULT_COLOR);
  };

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      maxWidth="xs"
      fullWidth
      slotProps={{ transition: { onEnter: handleOpen } }}
    >
      <DialogTitle>Create Tag</DialogTitle>
      <DialogContent>
        <TextField
          autoFocus
          label="Tag Name"
          fullWidth
          value={name}
          onChange={(e) => setName(e.target.value)}
          sx={{ mt: 1, mb: 2 }}
          placeholder="e.g., Profile, Holiday, Dinner Party"
        />
        <Typography
          id="tag-color-label"
          variant="caption"
          sx={{ color: 'text.secondary', mb: 1, display: 'block' }}
        >
          Select a color
        </Typography>
        {/* Swatches are buttons, so they have a name and work from the keyboard */}
        <Box
          role="group"
          aria-labelledby="tag-color-label"
          sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}
        >
          {PRESET_COLORS.map((c) => (
            <Box
              key={c.value}
              component="button"
              type="button"
              aria-label={c.name}
              aria-pressed={color === c.value}
              onClick={() => setColor(c.value)}
              sx={{
                width: 28,
                height: 28,
                p: 0,
                border: 'none',
                borderRadius: '50%',
                bgcolor: c.value,
                // The colour is what it is for, in a contrast theme too
                forcedColorAdjust: 'none',
                cursor: 'pointer',
                outline: color === c.value ? '2px solid' : 'none',
                outlineColor: 'text.primary',
                outlineOffset: 2,
                transition: 'outline 0.1s ease',
                '&:hover': { opacity: 0.8 },
                '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
              }}
            />
          ))}
        </Box>
        <Box sx={{ mt: 2 }}>
          <input
            type="color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
            style={{ width: 40, height: 28, border: 'none', cursor: 'pointer', padding: 0 }}
            title="Custom color"
            aria-label="Custom color"
          />
          <Typography variant="caption" sx={{ color: 'text.secondary', ml: 1 }}>
            or pick custom
          </Typography>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel}>Cancel</Button>
        <Button
          variant="contained"
          disabled={!name.trim()}
          onClick={() => onConfirm(name.trim(), color)}
        >
          Create
        </Button>
      </DialogActions>
    </Dialog>
  );
}
