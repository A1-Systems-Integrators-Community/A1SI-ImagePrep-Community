// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItem,
  ListItemText,
  Typography,
} from '@mui/material';
import { friendlyCode, type ShellResult } from '@/utils/desktopShell';
import { formatFileSize } from '@/utils/format';

/** What a bridge call is doing: waiting on the native dialog or the work (a restore), or its result. */
export type TransferState =
  | { phase: 'idle' }
  | { phase: 'working'; title: string }
  | { phase: 'result'; title: string; result: ShellResult };

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

function countsText(counts: Record<string, number>): string {
  const parts = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([table, n]) => `${n.toLocaleString()} ${table.replaceAll('_', ' ')}`);
  return parts.length ? parts.join(', ') : 'nothing';
}

/** What a folder import left out, in words; a reason not listed is not shown. */
const SKIPPED: Record<string, (n: number) => string> = {
  unsupported: (n) => `${plural(n, 'file')} of another kind`,
  symlink: (n) => `${plural(n, 'link')}, which ImagePrep doesn’t follow`,
  not_regular: (n) => plural(n, 'special file'),
  unreadable: (n) => `${plural(n, 'item')} that couldn’t be read`,
  too_deep: (n) => `${plural(n, 'folder')} nested too deeply`,
  package: (n) => plural(n, 'app or photo library', 'apps or photo libraries'),
  system_folder: (n) => plural(n, 'system folder'),
  inside_library: (n) => `ImagePrep’s own data ${n === 1 ? 'folder' : 'folders'}`,
  // A drop: a picture dragged straight from a web page or a mail has no file
  not_on_disk: (n) =>
    n === 1
      ? '1 item that isn’t a file on this computer (save it first)'
      : `${n.toLocaleString()} items that aren’t files on this computer (save them first)`,
};

function skippedText(skipped: Record<string, number>): string {
  return Object.entries(skipped)
    .filter(([reason, n]) => n > 0 && Object.hasOwn(SKIPPED, reason))
    .map(([reason, n]) => SKIPPED[reason]!(n))
    .join('; ');
}

function cancelledImport(added: number): string {
  if (added === 0) return 'Import cancelled before any image was imported.';
  const kept =
    added === 1
      ? 'was imported before you stopped it; it stays'
      : 'were imported before you stopped it; they stay';
  return `Import cancelled. ${plural(added, 'image')} ${kept} in your library.`;
}

function finishedImport(added: number, present: number): string {
  if (added > 0) return `Imported ${plural(added, 'image')}.`;
  return present > 0 ? 'Nothing new to import.' : 'No images were imported.';
}

function Body({ result }: { result: ShellResult }) {
  switch (result.kind) {
    case 'cancelled':
    case 'saved':
      return null;
    case 'restored':
      return <Alert severity="success">The backup was restored. ImagePrep is restarting.</Alert>;
    case 'error':
      return <Alert severity="error">{friendlyCode(result.code)}</Alert>;
    case 'imported': {
      // A picture the library has in another folder is imported again, under its name with "(Duplicate)"
      const added = result.imported + result.duplicates;
      const present = result.alreadyPresent ?? 0;
      const stopped = result.stopped === 'cancelled';
      const refused = result.refused.length + (result.refusedMore ?? 0);
      const leftOut = skippedText(result.skipped ?? {});
      return (
        <>
          <Alert severity={added > 0 && !stopped ? 'success' : 'info'} sx={{ mb: 1 }}>
            {stopped ? cancelledImport(added) : finishedImport(added, present)}
          </Alert>
          {stopped && (
            <Typography variant="body2" sx={{ mb: 1 }}>
              Import again to bring in the rest: pictures already in the folder are skipped.
            </Typography>
          )}
          {present > 0 && (
            <Typography variant="body2" sx={{ mb: 1 }}>
              {plural(present, 'image')} {present === 1 ? 'was' : 'were'} skipped as identical to a
              picture in this folder.
            </Typography>
          )}
          {result.error && (
            <Alert severity="error" sx={{ mb: 1 }}>
              The import stopped early: {friendlyCode(result.error.code)}
              {result.error.code === 'folder_not_found' &&
                added > 0 &&
                ' The images imported before that are at the top of your library.'}
            </Alert>
          )}
          {result.duplicates > 0 && (
            <Typography variant="body2" sx={{ mb: 1 }}>
              {plural(result.duplicates, 'image')} {result.duplicates === 1 ? 'was' : 'were'}{' '}
              already in your library, in another folder; the new{' '}
              {result.duplicates === 1 ? 'copy is' : 'copies are'} named “(Duplicate)”.
            </Typography>
          )}
          {leftOut && (
            <Typography variant="body2" sx={{ mb: 1 }}>
              Left out: {leftOut}.
            </Typography>
          )}
          {refused > 0 && (
            <>
              <Typography variant="subtitle2">
                {plural(refused, 'item')} could not be imported
              </Typography>
              <List dense aria-label="Items that could not be imported">
                {result.refused.map((file, index) => (
                  <ListItem key={`${file.name}-${index}`} disableGutters>
                    <ListItemText
                      primary={
                        // A name can hold direction marks: isolate it so it can't reorder the text around it
                        <Box component="span" sx={{ unicodeBidi: 'isolate' }}>
                          {file.name}
                        </Box>
                      }
                      secondary={friendlyCode(file.code)}
                    />
                  </ListItem>
                ))}
              </List>
              {result.refusedMore ? (
                <Typography variant="body2">and {plural(result.refusedMore, 'other')}.</Typography>
              ) : null}
            </>
          )}
        </>
      );
    }
    case 'exported':
      return (
        <>
          <Alert severity="success" sx={{ mb: 1 }}>
            Library exported: {countsText(result.counts)} ({formatFileSize(result.bytes)}).
          </Alert>
          {result.missingFiles > 0 && (
            <Alert severity="warning">
              {plural(result.missingFiles, 'image file')} could not be found on disk and{' '}
              {result.missingFiles === 1 ? 'was' : 'were'} left out of the export.
            </Alert>
          )}
        </>
      );
    case 'export-cancelled':
      return <Alert severity="info">Export cancelled. No file was written.</Alert>;
    case 'library-imported':
      return (
        <>
          {result.stopped === 'cancelled' ? (
            <>
              <Alert severity="info" sx={{ mb: 1 }}>
                Import cancelled. Brought in before you stopped it: {countsText(result.counts)}.
              </Alert>
              <Typography variant="body2" sx={{ mb: 1 }}>
                Import the same file again to bring in the rest.
              </Typography>
            </>
          ) : (
            <Alert severity="success" sx={{ mb: 1 }}>
              Library imported: {countsText(result.counts)}.
            </Alert>
          )}
          {result.duplicates > 0 && (
            <Typography variant="body2" sx={{ mb: 1 }}>
              {plural(result.duplicates, 'image')} already in your library{' '}
              {result.duplicates === 1 ? 'was' : 'were'} skipped.
            </Typography>
          )}
          {Object.entries(result.skipped).map(([code, n]) => (
            <Typography key={code} variant="body2">
              {plural(n, 'item')} skipped: {friendlyCode(code)}
            </Typography>
          ))}
        </>
      );
  }
}

interface Props {
  state: TransferState;
  onClose: () => void;
}

/** The result of a native-dialog call (image or folder import, library export or import, restore), and a restore's wait. */
export default function TransferResultDialog({ state, onClose }: Props) {
  // A cancelled dialog needs no result: the caller closes it.
  const open =
    state.phase !== 'idle' && !(state.phase === 'result' && state.result.kind === 'cancelled');
  const working = state.phase === 'working';
  return (
    <Dialog open={open} onClose={working ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{state.phase === 'idle' ? '' : state.title}</DialogTitle>
      <DialogContent>
        {state.phase === 'working' && (
          <Typography role="status" sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 1 }}>
            <CircularProgress size={24} /> Working. This can take a while for a large library.
          </Typography>
        )}
        {state.phase === 'result' && <Body result={state.result} />}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={working}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
