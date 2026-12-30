// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Typography } from '@mui/material';
import { getShell } from '@/utils/desktopShell';

/** A note on the automatic database backups (`engine/packages/storage/src/backup.ts`); desktop app only. */
export default function BackupsNote() {
  if (!getShell()) return null;
  return (
    <div>
      <Typography variant="subtitle2">Backups</Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        ImagePrep copies its database into the backups folder of its data folder about once a day
        and before each update, and keeps the last three. Use File, Restore a Backup to go back to
        one. Use File, Export Library to make a copy of your images and their history that you can
        keep elsewhere.
      </Typography>
    </div>
  );
}
