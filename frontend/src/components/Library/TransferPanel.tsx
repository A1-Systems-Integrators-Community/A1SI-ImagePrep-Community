// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect } from 'react';
import { Box, Button, LinearProgress, Paper, Typography } from '@mui/material';
import { useTransfersStore } from '@/store/transfers';
import { getShell, type TransferOperation, type TransferProgress } from '@/utils/desktopShell';
import { STATUSBAR_HEIGHT } from '@/utils/windowFrame';

const HEADINGS: Record<TransferOperation, string> = {
  'import-images': 'Importing images',
  'import-folder': 'Importing a folder',
  'export-library': 'Exporting your library',
  'import-library': 'Importing a library',
};

/** How far it has got, in words. */
function detail({ operation, done, total }: TransferProgress, cancelling: boolean): string {
  if (cancelling) return 'Cancelling. Finishing the file in hand…';
  if (total === null) {
    if (operation !== 'import-folder') return 'Getting ready…';
    if (done === 0) return 'Looking through the folder…';
    return `Looking through the folder: ${done.toLocaleString()} ${done === 1 ? 'picture' : 'pictures'} found`;
  }
  if (done >= total) return 'Finishing…';
  return `${done.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? 'file' : 'files'}`;
}

/**
 * The running import or export, with its Cancel, in a corner of every screen: drawn above the pages and the lock screen
 * alike (it shows counts, no names), so it stays in view wherever the person goes. A dialog covers it, as it
 * covers the page: a dialog holds the keyboard, so Cancel must not look reachable past one.
 */
export default function TransferPanel() {
  const progress = useTransfersStore((s) => s.progress);
  const cancelling = useTransfersStore((s) => s.cancelling);
  const cancel = useTransfersStore((s) => s.cancel);

  useEffect(() => {
    const { setProgress, resume } = useTransfersStore.getState();
    const stop = getShell()?.onTransferProgress?.(setProgress);
    // After listening: what is still running is told again at once
    void resume();
    return stop;
  }, []);

  if (!progress) return null;
  const heading = HEADINGS[progress.operation];
  const percent = progress.total ? Math.min(100, (progress.done / progress.total) * 100) : null;

  return (
    <Paper
      component="section"
      aria-label="Import and export progress"
      elevation={6}
      sx={{
        position: 'fixed',
        right: 16,
        bottom: STATUSBAR_HEIGHT + 16,
        width: 340,
        maxWidth: 'calc(100vw - 32px)',
        p: 2,
        zIndex: (t) => t.zIndex.modal - 1,
      }}
    >
      {/* Only the heading is announced: the counts change several times a second */}
      <Typography variant="subtitle2" role="status">
        {heading}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {detail(progress, cancelling)}
      </Typography>
      {/* A new bar once the total is known: the same one would slide back from full */}
      <LinearProgress
        key={percent === null ? 'waiting' : 'counting'}
        variant={percent === null ? 'indeterminate' : 'determinate'}
        {...(percent === null ? {} : { value: percent })}
        aria-label={heading}
        sx={{ my: 1.5 }}
      />
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button size="small" variant="outlined" onClick={cancel} disabled={cancelling}>
          {cancelling ? 'Cancelling…' : 'Cancel'}
        </Button>
      </Box>
    </Paper>
  );
}
