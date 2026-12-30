// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Button, Chip, Tooltip, Typography } from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import SelectAllIcon from '@mui/icons-material/SelectAll';
import DeselectIcon from '@mui/icons-material/Deselect';
import { useProcessingStore } from '@/store/processing';
import { useNotificationsStore } from '@/store/notifications';
import { useJobPolling } from '@/hooks/useJobPolling';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import JobCard from './JobCard';
import * as api from '@/api/endpoints';
import type { BatchRun, JobStatus, ProcessingJob } from '@/types';

/** Poll rounds in a row with no answer (about 9 s at 3 s each) before the status dot warns. */
const POLL_FAILURES_BEFORE_WARNING = 3;

type JobLike = (ProcessingJob | BatchRun) & { output_count?: number };

interface JobListProps {
  batchId: string;
  refreshTrigger?: number;
  onJobComplete?: (jobId: string, status: JobStatus) => void;
}

/**
 * Unified job list combining active jobs (from the store, kept current by polling)
 * with historical batch runs (from API). Deduplicates by ID — store wins
 * for active jobs since it has live progress.
 */
export default function JobList({ batchId, refreshTrigger, onJobComplete }: JobListProps) {
  const { activeJobs, fetchJobs, removeJob } = useProcessingStore();
  const addToast = useNotificationsStore((s) => s.addToast);

  const [batchRuns, setBatchRuns] = useState<BatchRun[]>([]);
  // The batch whose runs were last fetched (answered or failed): until then, this batch is loading.
  const [runsFetchedFor, setRunsFetchedFor] = useState<string | null>(null);
  const isLoading = runsFetchedFor !== batchId;
  const [selectedJobIds, setSelectedJobIds] = useState<Set<string>>(new Set());
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [singleDeleteId, setSingleDeleteId] = useState<string | null>(null);

  // Fetch active jobs scoped to this batch
  useEffect(() => {
    fetchJobs(batchId);
  }, [fetchJobs, batchId]);

  // Fetch batch runs
  const fetchRuns = useCallback(async () => {
    try {
      const { data } = await api.listBatchRuns(batchId);
      setBatchRuns(data);
    } catch {
      // Non-critical
    } finally {
      setRunsFetchedFor(batchId);
    }
  }, [batchId]);

  // On mount, a batch change or a refresh: the same request, its result applied only while this
  // effect is current (state set in the promise, never synchronously in the effect).
  useEffect(() => {
    let cancelled = false;
    api
      .listBatchRuns(batchId)
      .then(({ data }) => {
        if (!cancelled) setBatchRuns(data);
      })
      .catch(() => {
        // Non-critical
      })
      .finally(() => {
        if (!cancelled) setRunsFetchedFor(batchId);
      });
    return () => {
      cancelled = true;
    };
  }, [batchId, refreshTrigger]);

  // Active jobs are polled
  const jobIds = useMemo(() => Array.from(activeJobs.keys()), [activeJobs]);

  const { consecutiveFailures } = useJobPolling(jobIds, {
    onJobComplete: (jobId, status) => {
      onJobComplete?.(jobId, status);
      // Refresh runs to pick up the completed job
      fetchRuns();
      // Auto-remove from active store after delay
      setTimeout(() => removeJob(jobId), 5000);
    },
  });

  // Merge active jobs + batch runs, deduplicate by ID (active wins)
  const mergedJobs = useMemo<JobLike[]>(() => {
    const jobMap = new Map<string, JobLike>();

    // Add batch runs first (historical)
    for (const run of batchRuns) {
      jobMap.set(run.id, run);
    }

    // Override with active jobs (live progress)
    for (const [id, job] of activeJobs.entries()) {
      if (job.batch === batchId) {
        jobMap.set(id, job);
      }
    }

    // Sort newest first
    return Array.from(jobMap.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );
  }, [batchRuns, activeJobs, batchId]);

  // Selection helpers
  const terminalJobs = useMemo(
    () => mergedJobs.filter((j) => !['pending', 'running'].includes(j.status)),
    [mergedJobs],
  );
  const anySelected = selectedJobIds.size > 0;

  const toggleSelect = useCallback((id: string) => {
    setSelectedJobIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectAllTerminal = useCallback(() => {
    setSelectedJobIds(new Set(terminalJobs.map((j) => j.id)));
  }, [terminalJobs]);

  const clearSelection = useCallback(() => {
    setSelectedJobIds(new Set());
  }, []);

  const handleSingleDelete = useCallback((id: string) => {
    setSingleDeleteId(id);
    setDeleteDialogOpen(true);
  }, []);

  const handleDeleteConfirm = useCallback(async () => {
    const idsToDelete = singleDeleteId ? [singleDeleteId] : Array.from(selectedJobIds);
    try {
      await api.bulkDeleteJobs(idsToDelete);
      addToast({ message: `Deleted ${idsToDelete.length} job(s)`, severity: 'success' });
      // Immediately remove from local state so UI updates instantly
      const deletedSet = new Set(idsToDelete);
      setBatchRuns((prev) => prev.filter((r) => !deletedSet.has(r.id)));
      for (const id of idsToDelete) {
        removeJob(id);
      }
      setSelectedJobIds(new Set());
      // Also refetch to ensure server-side consistency
      fetchRuns();
    } catch {
      addToast({ message: 'Failed to delete jobs', severity: 'error' });
    }
    setDeleteDialogOpen(false);
    setSingleDeleteId(null);
  }, [singleDeleteId, selectedJobIds, addToast, fetchRuns, removeJob]);

  const hasActiveJobs = mergedJobs.some((j) => j.status === 'pending' || j.status === 'running');

  if (mergedJobs.length === 0 && !isLoading) return null;

  // After a few poll rounds with no answer the dot turns to a warning; the next answer turns it
  // back.
  const pollingStalled = consecutiveFailures >= POLL_FAILURES_BEFORE_WARNING;
  const connectionLabel = pollingStalled ? 'Updates paused, retrying' : 'Updates by polling';
  const connectionColor = pollingStalled ? 'warning.main' : 'success.main';

  return (
    <Box sx={{ mt: 3 }}>
      {/* Header */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap' }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          Processing Jobs
        </Typography>
        <Chip label={mergedJobs.length} size="small" variant="outlined" />
        {/* Connection status only shown when active jobs exist */}
        {hasActiveJobs && (
          <Tooltip title={connectionLabel} arrow>
            <FiberManualRecordIcon
              sx={{ fontSize: 10, color: connectionColor }}
              aria-label={connectionLabel}
            />
          </Tooltip>
        )}
        <Box sx={{ flex: 1 }} />

        {/* Selection actions */}
        {anySelected ? (
          <>
            <Button size="small" startIcon={<DeselectIcon />} onClick={clearSelection}>
              Deselect ({selectedJobIds.size})
            </Button>
            <Button
              size="small"
              color="error"
              variant="outlined"
              startIcon={<DeleteIcon />}
              onClick={() => {
                setSingleDeleteId(null);
                setDeleteDialogOpen(true);
              }}
            >
              Delete Selected ({selectedJobIds.size})
            </Button>
          </>
        ) : terminalJobs.length > 1 ? (
          <Button size="small" startIcon={<SelectAllIcon />} onClick={selectAllTerminal}>
            Select All
          </Button>
        ) : null}
      </Box>

      {/* Job cards */}
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {mergedJobs.map((job) => (
          <JobCard
            key={job.id}
            job={job}
            selected={selectedJobIds.has(job.id)}
            showCheckbox={anySelected}
            onToggleSelect={toggleSelect}
            onDelete={handleSingleDelete}
            onRefresh={fetchRuns}
          />
        ))}
      </Box>

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={deleteDialogOpen}
        title="Delete Processing Job(s)"
        message={`Delete ${singleDeleteId ? '1 job' : `${selectedJobIds.size} selected job(s)`} and all associated output images? This cannot be undone.`}
        confirmLabel="Delete"
        confirmColor="error"
        onConfirm={handleDeleteConfirm}
        onCancel={() => {
          setDeleteDialogOpen(false);
          setSingleDeleteId(null);
        }}
      />
    </Box>
  );
}
