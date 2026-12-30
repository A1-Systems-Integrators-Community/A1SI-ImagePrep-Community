// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useMemo, useRef, useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  List,
  ListItem,
  ListItemText,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import LockIcon from '@mui/icons-material/Lock';
import { useProcessingStore } from '@/store/processing';
import { useNotificationsStore } from '@/store/notifications';
import { refusalDetail } from '@/utils/apiError';
import * as api from '@/api/endpoints';
import type { ProcessingPresetSummary } from '@/types';

interface PresetManagerProps {
  open: boolean;
  onClose: () => void;
}

export default function PresetManager({ open, onClose }: PresetManagerProps) {
  const presets = useProcessingStore((s) => s.presets);
  const savePreset = useProcessingStore((s) => s.savePreset);
  const deletePreset = useProcessingStore((s) => s.deletePreset);
  const loadPreset = useProcessingStore((s) => s.loadPreset);
  const fetchPresets = useProcessingStore((s) => s.fetchPresets);
  const addToast = useNotificationsStore((s) => s.addToast);

  const [newPresetName, setNewPresetName] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const systemPresets = useMemo(() => presets.filter((p) => p.is_system), [presets]);
  const userPresets = useMemo(() => presets.filter((p) => !p.is_system), [presets]);

  const handleSave = async () => {
    const name = newPresetName.trim();
    if (!name) return;
    setIsSaving(true);
    try {
      await savePreset(name);
      setNewPresetName('');
      addToast({ message: `Preset "${name}" saved`, severity: 'success' });
      // Re-fetch to ensure selector dropdown stays in sync
      fetchPresets();
    } catch (err) {
      const refusal = refusalDetail(err);
      addToast({
        message: refusal ? `Failed to save preset: ${refusal}` : 'Failed to save preset',
        severity: 'error',
      });
    } finally {
      setIsSaving(false);
    }
  };

  // The list holds summaries, so a preset is
  // fetched in full before it loads, as Load Preset does. One load at a time: a second click while
  // one is fetched does nothing (a ref, since a disabled button inside a Tooltip warns)
  const loading = useRef(false);
  const handleLoad = async (preset: ProcessingPresetSummary) => {
    if (loading.current) return;
    loading.current = true;
    try {
      const { data } = await api.getPreset(preset.id);
      loadPreset(data);
      onClose();
    } catch {
      addToast({ message: 'The preset could not be loaded. Try again.', severity: 'error' });
    } finally {
      loading.current = false;
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deletePreset(id);
      addToast({ message: 'Preset deleted', severity: 'success' });
      // Re-fetch to ensure selector dropdown stays in sync
      fetchPresets();
    } catch {
      addToast({ message: 'Failed to delete preset', severity: 'error' });
    } finally {
      setDeleteId(null);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Manage Presets</DialogTitle>
      <DialogContent dividers>
        {/* Save current options as new preset */}
        <Typography variant="subtitle2" sx={{ mb: 1 }}>
          Save Current Options
        </Typography>
        <Box sx={{ display: 'flex', gap: 1, mb: 3 }}>
          <TextField
            size="small"
            fullWidth
            placeholder="Preset name"
            value={newPresetName}
            onChange={(e) => setNewPresetName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleSave();
              }
            }}
          />
          <Button
            variant="contained"
            size="small"
            onClick={handleSave}
            disabled={!newPresetName.trim() || isSaving}
            sx={{ whiteSpace: 'nowrap' }}
          >
            Save
          </Button>
        </Box>

        <Divider />

        {/* User presets */}
        <Typography variant="subtitle2" sx={{ mt: 2, mb: 1 }}>
          My Presets
        </Typography>
        {userPresets.length === 0 ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', py: 1 }}>
            No custom presets yet
          </Typography>
        ) : (
          <List dense disablePadding>
            {userPresets.map((preset) => (
              <ListItem
                key={preset.id}
                secondaryAction={
                  <Box sx={{ display: 'flex', gap: 0.5 }}>
                    <Tooltip title="Load preset">
                      <IconButton
                        size="small"
                        onClick={() => void handleLoad(preset)}
                        aria-label={`Load preset ${preset.name}`}
                      >
                        <EditIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                    <Tooltip title="Delete preset">
                      <IconButton
                        size="small"
                        color="error"
                        onClick={() => setDeleteId(preset.id)}
                        aria-label={`Delete preset ${preset.name}`}
                      >
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                }
              >
                <ListItemText
                  primary={preset.name}
                  secondary={`${preset.output_format.toUpperCase()} - Q${preset.quality}`}
                />
              </ListItem>
            ))}
          </List>
        )}

        {/* System presets (read-only) */}
        {systemPresets.length > 0 && (
          <>
            <Divider sx={{ mt: 2 }} />
            <Typography variant="subtitle2" sx={{ mt: 2, mb: 1 }}>
              System Presets
            </Typography>
            <List dense disablePadding>
              {systemPresets.map((preset) => (
                <ListItem
                  key={preset.id}
                  secondaryAction={
                    <Tooltip title="System presets are read-only">
                      <LockIcon fontSize="small" sx={{ color: 'text.disabled' }} />
                    </Tooltip>
                  }
                >
                  <ListItemText
                    primary={preset.name}
                    secondary={`${preset.output_format.toUpperCase()} - Q${preset.quality}`}
                  />
                </ListItem>
              ))}
            </List>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>

      {/* Delete confirmation dialog */}
      <Dialog open={deleteId !== null} onClose={() => setDeleteId(null)} maxWidth="xs">
        <DialogTitle>Delete Preset</DialogTitle>
        <DialogContent>
          <Typography>
            Are you sure you want to delete this preset? This action cannot be undone.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteId(null)}>Cancel</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => deleteId && handleDelete(deleteId)}
          >
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
}
