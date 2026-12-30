// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import LightModeIcon from '@mui/icons-material/LightMode';
import DarkModeIcon from '@mui/icons-material/DarkMode';
import SystemIcon from '@mui/icons-material/SettingsBrightness';
import BackupsNote from '@/components/Library/BackupsNote';
import SecuritySettings from '@/components/Session/SecuritySettings';
import { useAuthStore } from '@/store/auth';
import { useAppStore, type ColorScheme } from '@/store/app';

/** The app's settings, in a window of their own over the current page (File > Settings, Ctrl+,). */
export default function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const user = useAuthStore((s) => s.user);
  const { colorScheme, setColorScheme } = useAppStore();

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Settings</DialogTitle>
      <DialogContent dividers>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Box>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              Name
            </Typography>
            <Typography variant="body1">
              {user ? `${user.first_name} ${user.last_name}`.trim() : ''}
            </Typography>
          </Box>

          <Divider />
          <Typography variant="h6" component="h2">
            Appearance
          </Typography>
          <ToggleButtonGroup
            value={colorScheme}
            exclusive
            onChange={(_, value: ColorScheme | null) => {
              if (value) setColorScheme(value);
            }}
            size="small"
            aria-label="Appearance"
          >
            <ToggleButton value="light">
              <LightModeIcon sx={{ mr: 0.5 }} fontSize="small" />
              Light
            </ToggleButton>
            <ToggleButton value="dark">
              <DarkModeIcon sx={{ mr: 0.5 }} fontSize="small" />
              Dark
            </ToggleButton>
            <ToggleButton value="system">
              <SystemIcon sx={{ mr: 0.5 }} fontSize="small" />
              System
            </ToggleButton>
          </ToggleButtonGroup>

          <Divider />
          <SecuritySettings />

          <Divider />
          <BackupsNote />

          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {import.meta.env.APP_NAME} {import.meta.env.APP_VERSION} - A1 Systems Integrators LLC
          </Typography>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
