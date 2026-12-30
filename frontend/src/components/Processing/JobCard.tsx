// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useRef, useState } from 'react';
import {
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  CircularProgress,
  Collapse,
  IconButton,
  LinearProgress,
  Link,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import CancelIcon from '@mui/icons-material/Cancel';
import DeleteIcon from '@mui/icons-material/Delete';
import DownloadIcon from '@mui/icons-material/Download';
import EditIcon from '@mui/icons-material/Edit';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import type { BatchRun, JobStatus, ProcessingJob, ResizeMode } from '@/types';
import { useProcessingStore } from '@/store/processing';
import { pageModule } from '@/modules';
import { useNotificationsStore } from '@/store/notifications';
import { formatDateTime, formatDuration } from '@/utils/format';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import { saveDownload, ShellDownloadError } from '@/utils/download';
import { RESIZE_MODE_NAMES, formatTargetSize } from './optionLabels';
import JobFailures from './JobFailures';

const STATUS_COLORS: Record<
  JobStatus,
  'default' | 'primary' | 'success' | 'error' | 'warning' | 'info'
> = {
  pending: 'default',
  running: 'primary',
  completed: 'success',
  failed: 'error',
  cancelled: 'warning',
  partial: 'info',
};

const STATUS_LABELS: Record<JobStatus, string> = {
  pending: 'Pending',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  partial: 'Partial',
};

/** Extracts a readable summary of processing options from a snapshot. */
function formatOptionsSnapshot(snapshot: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const format = snapshot.output_format as string;
  // A width alone is a responsive breakpoint's (or a one-sided resize): `1280w`
  const size = formatTargetSize(
    (snapshot.target_width as number | null) ?? null,
    (snapshot.target_height as number | null) ?? null,
  );
  if (format) {
    lines.push(`Format: ${format.toUpperCase()}${size ? ` (${size})` : ''}`);
  }
  if (snapshot.quality) lines.push(`Quality: ${snapshot.quality}`);
  const resizeMode = snapshot.resize_mode as string | undefined;
  if (resizeMode && resizeMode !== 'fit') {
    lines.push(`Resize: ${RESIZE_MODE_NAMES[resizeMode as ResizeMode] ?? resizeMode}`);
  }
  // A profile photo preset's (X, Instagram): the form has no control for it, so the card says so
  if (snapshot.circle_crop === true) lines.push('Circle crop');
  return [...lines, ...(pageModule.jobLines?.(snapshot) ?? [])];
}

const STAGE_LABELS: Record<string, string> = {
  resize: 'Resizing',
  upscale: 'Upscaling',
};

/** "Upscaling" for the API's stage name; any other is shown as its words. */
function stageLabel(stage: string): string {
  if (STAGE_LABELS[stage]) return STAGE_LABELS[stage];
  const words = stage.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

type JobLike = (ProcessingJob | BatchRun) & { output_count?: number };

interface JobCardProps {
  job: JobLike;
  selected?: boolean;
  showCheckbox?: boolean;
  onToggleSelect?: (id: string) => void;
  onDelete?: (id: string) => void;
  onRefresh?: () => void;
}

export default function JobCard({
  job,
  selected = false,
  showCheckbox = false,
  onToggleSelect,
  onDelete,
  onRefresh,
}: JobCardProps) {
  const cancelJob = useProcessingStore((s) => s.cancelJob);
  const renameJob = useProcessingStore((s) => s.renameJob);
  const addToast = useNotificationsStore((s) => s.addToast);

  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  // The menu's Rename opens the field only once the menu has closed: while it closes, MUI hands the
  // focus back to the actions button, which blurred a field opened at once, and the blur submitted
  // the unchanged name ("Job renamed") before anyone could type.
  const [renameOnMenuClose, setRenameOnMenuClose] = useState(false);
  const [editName, setEditName] = useState(job.name || '');
  const [isDownloading, setIsDownloading] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const renameSubmittedRef = useRef(false);

  const isActive = job.status === 'pending' || job.status === 'running';
  const isTerminal = !isActive;
  const counted =
    job.total_images > 0
      ? Math.round((((job as ProcessingJob).completed_images ?? 0) / job.total_images) * 100)
      : 0;
  // The API's own figure counts the running image's share (an upscale of minutes would sit still otherwise).
  const percent =
    job.status === 'running' ? Math.max(counted, Math.floor(job.progress_percent ?? 0)) : counted;
  const stage = job.status === 'running' ? ((job as ProcessingJob).stage ?? '') : '';
  const eta = job.status === 'running' ? ((job as ProcessingJob).image_eta_seconds ?? null) : null;

  const displayName =
    job.name ||
    (job as ProcessingJob).preset_name ||
    (job as BatchRun).preset_name ||
    `Job ${job.id.slice(0, 8)}`;
  const outputCount = (job as BatchRun).output_count ?? 0;
  const settingsLines = formatOptionsSnapshot(job.options_snapshot);

  const handleCancel = useCallback(async () => {
    try {
      await cancelJob(job.id);
    } catch {
      addToast({ message: 'Failed to cancel job', severity: 'error' });
    }
  }, [job.id, cancelJob, addToast]);

  const handleRenameSubmit = useCallback(async () => {
    if (renameSubmittedRef.current || !editName.trim()) return;
    renameSubmittedRef.current = true;
    try {
      await renameJob(job.id, editName.trim());
      addToast({ message: 'Job renamed', severity: 'success' });
    } catch {
      addToast({ message: 'Failed to rename job', severity: 'error' });
    }
    setIsRenaming(false);
    renameSubmittedRef.current = false;
    onRefresh?.();
  }, [job.id, editName, renameJob, addToast, onRefresh]);

  const handleRenameCancel = useCallback(() => {
    renameSubmittedRef.current = true; // Prevent blur from submitting
    setIsRenaming(false);
    setTimeout(() => {
      renameSubmittedRef.current = false;
    }, 0);
  }, []);

  const handleDownload = useCallback(async () => {
    setIsDownloading(true);
    setMenuAnchor(null);
    try {
      await saveDownload({ kind: 'job', id: job.id });
    } catch (err) {
      const reason = err instanceof ShellDownloadError ? `. ${err.message}` : '';
      addToast({ message: `Failed to download outputs${reason}`, severity: 'error' });
    } finally {
      setIsDownloading(false);
    }
  }, [job.id, addToast]);

  const handleDelete = useCallback(() => {
    setMenuAnchor(null);
    onDelete?.(job.id);
  }, [job.id, onDelete]);

  return (
    <Card
      variant="outlined"
      sx={{
        opacity: job.status === 'cancelled' ? 0.6 : 1,
        borderColor: isActive ? 'primary.main' : 'divider',
        transition: 'opacity 0.3s ease',
        '&:hover .job-checkbox': { opacity: 1 },
      }}
    >
      <CardContent sx={{ py: 1.5, px: 2, '&:last-child': { pb: 1.5 } }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          {/* Checkbox for multi-select — visible on hover or when any are selected */}
          {isTerminal && (
            <Checkbox
              className="job-checkbox"
              size="small"
              checked={selected}
              onClick={(e) => {
                e.stopPropagation();
                onToggleSelect?.(job.id);
              }}
              sx={{
                p: 0,
                opacity: selected || showCheckbox ? 1 : 0,
                transition: 'opacity 0.15s ease',
              }}
            />
          )}

          {/* Progress indicator */}
          <Box sx={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
            <CircularProgress
              variant={isActive && percent === 0 ? 'indeterminate' : 'determinate'}
              value={percent}
              size={40}
              thickness={4}
              color={
                STATUS_COLORS[job.status] === 'default'
                  ? 'primary'
                  : (STATUS_COLORS[job.status] as
                      'primary' | 'success' | 'error' | 'warning' | 'info')
              }
            />
            <Box
              sx={{
                position: 'absolute',
                top: 0,
                left: 0,
                bottom: 0,
                right: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Typography variant="caption" sx={{ fontWeight: 600, fontSize: '0.65rem' }}>
                {percent}%
              </Typography>
            </Box>
          </Box>

          {/* Main info */}
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.25 }}>
              {/* Name / editable */}
              {isRenaming ? (
                <TextField
                  size="small"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  onBlur={handleRenameSubmit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleRenameSubmit();
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      handleRenameCancel();
                    }
                  }}
                  autoFocus
                  variant="standard"
                  sx={{ flex: 1 }}
                  slotProps={{
                    htmlInput: {
                      'aria-label': 'Run name',
                      style: { fontSize: '0.875rem', fontWeight: 500 },
                    },
                  }}
                />
              ) : (
                <Typography variant="body2" noWrap sx={{ fontWeight: 500, flex: 1, minWidth: 0 }}>
                  {displayName}
                </Typography>
              )}
              <Chip
                label={STATUS_LABELS[job.status]}
                color={STATUS_COLORS[job.status]}
                size="small"
                variant="outlined"
                sx={{ flexShrink: 0 }}
              />
            </Box>

            {/* Stats row */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                {(job as ProcessingJob).completed_images ?? 0}/{job.total_images} images
              </Typography>
              {outputCount > 0 && (
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                  {outputCount} outputs
                </Typography>
              )}
              {stage && (
                <Typography variant="caption" sx={{ color: 'text.accent' }}>
                  {stageLabel(stage)}
                  {eta !== null && eta > 0
                    ? `, about ${formatDuration(eta)} left for this image`
                    : ''}
                </Typography>
              )}
              {job.failed_images > 0 && (
                <Link
                  component="button"
                  type="button"
                  variant="caption"
                  title="Show what failed"
                  onClick={() => setExpanded(true)}
                  sx={{ color: 'error.main' }}
                >
                  {job.failed_images} failed
                </Link>
              )}
              <Typography variant="caption" sx={{ color: 'text.disabled' }}>
                {formatDateTime(job.created_at)}
              </Typography>
            </Box>
          </Box>

          {/* Actions */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
            {isActive && (
              <Button
                variant="outlined"
                color="error"
                size="small"
                startIcon={<CancelIcon />}
                onClick={() => setConfirmCancel(true)}
              >
                Cancel
              </Button>
            )}
            {isDownloading && <CircularProgress size={20} />}
            <IconButton
              size="small"
              onClick={() => setExpanded((p) => !p)}
              aria-label="Toggle details"
            >
              {expanded ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
            </IconButton>
            <IconButton
              size="small"
              onClick={(e) => {
                // A Rename whose menu reopened before it finished closing never reached onExited;
                // without this, the next close (Download, Delete, Escape) would open the field
                setRenameOnMenuClose(false);
                setMenuAnchor(e.currentTarget);
              }}
              aria-label="Job actions"
            >
              <MoreVertIcon fontSize="small" />
            </IconButton>
          </Box>
        </Box>

        {/* Progress bar for active jobs */}
        {isActive && (
          <LinearProgress
            variant={job.status === 'pending' ? 'indeterminate' : 'determinate'}
            value={percent}
            sx={{ mt: 1, borderRadius: 1 }}
          />
        )}

        {/* Expanded options detail */}
        <Collapse in={expanded}>
          <Box sx={{ mt: 1.5, pl: 1, borderLeft: 2, borderColor: 'divider' }}>
            {expanded && (job.failed_images > 0 || job.status === 'failed') && (
              <JobFailures jobId={job.id} failed={job.failed_images} />
            )}
            <Typography
              variant="caption"
              sx={{ color: 'text.secondary', fontWeight: 600, display: 'block', mb: 0.5 }}
            >
              Processing options:
            </Typography>
            {settingsLines.map((line, i) => (
              <Typography
                key={i}
                variant="caption"
                sx={{ color: 'text.secondary', display: 'block' }}
              >
                {line}
              </Typography>
            ))}
            {(job as ProcessingJob).preset_name || (job as BatchRun).preset_name ? (
              <Typography
                variant="caption"
                sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}
              >
                Preset: {(job as ProcessingJob).preset_name || (job as BatchRun).preset_name}
              </Typography>
            ) : null}
            {(job as BatchRun).created_by_username && (
              <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                By: {(job as BatchRun).created_by_username}
              </Typography>
            )}
          </Box>
        </Collapse>
      </CardContent>

      <ConfirmDialog
        open={confirmCancel}
        title="Cancel this job?"
        message="Images already finished keep their outputs. The image being processed stops and leaves no output."
        confirmLabel="Cancel job"
        cancelLabel="Keep running"
        confirmColor="error"
        onConfirm={() => {
          setConfirmCancel(false);
          handleCancel();
        }}
        onCancel={() => setConfirmCancel(false)}
      />

      {/* Popup menu */}
      <Menu
        anchorEl={menuAnchor}
        open={Boolean(menuAnchor)}
        onClose={() => setMenuAnchor(null)}
        slotProps={{
          transition: {
            onExited: () => {
              if (!renameOnMenuClose) return;
              setRenameOnMenuClose(false);
              setEditName(job.name || '');
              setIsRenaming(true);
            },
          },
        }}
      >
        {outputCount > 0 && (
          <MenuItem onClick={handleDownload} disabled={isDownloading}>
            <ListItemIcon>
              <DownloadIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>Download Outputs (ZIP)</ListItemText>
          </MenuItem>
        )}
        <MenuItem
          onClick={() => {
            setMenuAnchor(null);
            setRenameOnMenuClose(true);
          }}
        >
          <ListItemIcon>
            <EditIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Rename</ListItemText>
        </MenuItem>
        {isTerminal && (
          <MenuItem onClick={handleDelete}>
            <ListItemIcon>
              <DeleteIcon fontSize="small" color="error" />
            </ListItemIcon>
            <ListItemText sx={{ color: 'error.main' }}>Delete</ListItemText>
          </MenuItem>
        )}
      </Menu>
    </Card>
  );
}
