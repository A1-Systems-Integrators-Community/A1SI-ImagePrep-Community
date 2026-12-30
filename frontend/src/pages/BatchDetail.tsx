// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import {
  Box,
  Button,
  CircularProgress,
  Toolbar,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import AddPhotoAlternateIcon from '@mui/icons-material/AddPhotoAlternate';
import DeleteIcon from '@mui/icons-material/Delete';
import PageHeader from '@/components/common/PageHeader';
import ImageGrid from '@/components/ImageGrid/ImageGrid';
import ViewToggle from '@/components/ImageGrid/ViewToggle';
import ImageListError from '@/components/ImageGrid/ImageListError';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import BatchProcessingPanel from '@/components/Processing/BatchProcessingPanel';
import JobList from '@/components/Processing/JobList';
import ImagePickerDialog from '@/components/ImagePicker/ImagePickerDialog';
import { useImagesStore } from '@/store/images';
import { useProcessingStore } from '@/store/processing';
import { useNotificationsStore } from '@/store/notifications';
import * as api from '@/api/endpoints';
import { apiErrorDetail, refusalDetail } from '@/utils/apiError';
import { useBatchMemberIds } from '@/hooks/useBatchMemberIds';
import {
  HEADER_HEIGHT_VAR,
  STATUSBAR_HEIGHT,
  TITLEBAR_HEIGHT,
  belowHeader,
} from '@/utils/windowFrame';
import type { Batch, JobStatus } from '@/types';

export default function BatchDetail() {
  const { id } = useParams<{ id: string }>();
  const theme = useTheme();
  const isWide = useMediaQuery(theme.breakpoints.up('lg'));
  const { items, selectedIds, clearSelection, fetchBatchImages } = useImagesStore();
  const { submitJob, activeJobs } = useProcessingStore();
  const addToast = useNotificationsStore((s) => s.addToast);

  // Check if there's an active (pending/running) job for this batch
  const hasActiveJob = Array.from(activeJobs.values()).some(
    (j) => j.batch === id && (j.status === 'pending' || j.status === 'running'),
  );

  // The batch kept with the id it was loaded for (null: it failed): loading until this id's arrives.
  const [loaded, setLoaded] = useState<{ id: string; batch: Batch | null } | null>(null);
  const isLoading = loaded === null || loaded.id !== id;
  const batch = loaded !== null && loaded.id === id ? loaded.batch : null;
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [runRefreshTrigger, setRunRefreshTrigger] = useState(0);
  const memberIds = useBatchMemberIds(id, pickerOpen);

  // Fetch batch details. A response for a batch the page has left is dropped.
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    api
      .getBatch(id)
      .then(({ data }) => {
        if (!cancelled) setLoaded({ id, batch: data });
      })
      .catch(() => {
        if (cancelled) return;
        addToast({ message: 'Failed to load batch', severity: 'error' });
        setLoaded({ id, batch: null });
      });
    return () => {
      cancelled = true;
    };
  }, [id, addToast]);

  // A refresh after adding or removing images updates the batch only if it is still the one shown.
  const refreshBatch = useCallback((batchId: string) => {
    api
      .getBatch(batchId)
      .then(({ data }) =>
        setLoaded((current) => (current?.id === batchId ? { id: batchId, batch: data } : current)),
      )
      .catch(() => {});
  }, []);

  // Fetch images for this batch
  useEffect(() => {
    if (!id) return;
    fetchBatchImages(id);
  }, [id, fetchBatchImages]);

  const handleRemoveSelected = async () => {
    if (!id || selectedIds.size === 0) return;
    try {
      await api.removeImagesFromBatch(id, Array.from(selectedIds));
      clearSelection();
      fetchBatchImages(id);
      refreshBatch(id);
      addToast({
        message: `Removed ${selectedIds.size} images from batch`,
        severity: 'success',
      });
    } catch {
      addToast({ message: 'Failed to remove images', severity: 'error' });
    }
  };

  const handleAddImages = useCallback(
    async (imageIds: string[]) => {
      if (!id || imageIds.length === 0) return;
      try {
        // Fewer than were picked when some were in the batch already (picked before the picker had
        // read the whole batch).
        const { data } = await api.addImagesToBatch(id, imageIds);
        fetchBatchImages(id);
        refreshBatch(id);
        addToast(
          data.added === 0
            ? { message: 'Those images are already in this batch', severity: 'info' }
            : {
                message: `Added ${data.added} image${data.added !== 1 ? 's' : ''} to batch`,
                severity: 'success',
              },
        );
      } catch (err) {
        // The API's reason when it gives one
        const detail = apiErrorDetail(err);
        addToast({
          message: detail
            ? `Failed to add images to batch: ${detail}`
            : 'Failed to add images to batch',
          severity: 'error',
        });
      }
      setPickerOpen(false);
    },
    [id, fetchBatchImages, refreshBatch, addToast],
  );

  const handleProcessAll = useCallback(async () => {
    if (!id) return;
    setIsSubmitting(true);
    try {
      await submitJob({ batch_id: id });
      addToast({ message: 'Processing all images in batch', severity: 'info' });
      setRunRefreshTrigger((n) => n + 1);
    } catch (err) {
      // The API's reason when it gives one
      const detail = refusalDetail(err) ?? apiErrorDetail(err);
      addToast({
        message: detail
          ? `Failed to submit processing job: ${detail}`
          : 'Failed to submit processing job',
        severity: 'error',
      });
    } finally {
      setIsSubmitting(false);
    }
  }, [id, submitJob, addToast]);

  const handleJobComplete = useCallback(
    (_jobId: string, status: JobStatus) => {
      if (id) fetchBatchImages(id);
      setRunRefreshTrigger((n) => n + 1);
      if (status === 'completed' || status === 'partial') {
        addToast({
          message:
            status === 'completed'
              ? 'Processing completed'
              : 'Processing completed with some failures',
          severity: status === 'completed' ? 'success' : 'warning',
        });
      } else if (status === 'failed') {
        addToast({ message: 'Processing job failed', severity: 'error' });
      }
    },
    [id, fetchBatchImages, addToast],
  );

  if (isLoading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
        <CircularProgress />
      </Box>
    );
  }

  if (!batch) {
    return (
      <Box sx={{ py: 4 }}>
        <Typography variant="h6" sx={{ color: 'text.secondary' }}>
          Batch not found
        </Typography>
      </Box>
    );
  }

  return (
    <Box>
      <PageHeader
        title={batch.name}
        subtitle={batch.description || `${batch.image_count} images`}
        backTo={{ label: 'Batches', path: '/batches' }}
      />

      {/* Two-column layout: content left, processing panel right */}
      <Box
        sx={{
          display: 'flex',
          flexDirection: isWide ? 'row' : 'column',
          gap: 3,
          alignItems: 'flex-start',
        }}
      >
        {/* Left column: toolbar + images + jobs */}
        <Box sx={{ flex: '1 1 0%', minWidth: 0 }}>
          {/* Toolbar: Add Images + View Toggle + selection actions */}
          <Toolbar
            disableGutters
            sx={{ justifyContent: 'space-between', mb: 1, minHeight: 'auto' }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <Button
                variant="contained"
                size="small"
                startIcon={<AddPhotoAlternateIcon />}
                onClick={() => setPickerOpen(true)}
              >
                Add Images
              </Button>
              <ViewToggle />
              {selectedIds.size > 0 && (
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {selectedIds.size} selected
                </Typography>
              )}
            </Box>
            {selectedIds.size > 0 && (
              <Button
                variant="outlined"
                color="error"
                size="small"
                startIcon={<DeleteIcon />}
                onClick={() => setShowDeleteDialog(true)}
              >
                Remove Selected
              </Button>
            )}
          </Toolbar>

          {/* A failed load of the batch's images says so, rather than passing for an empty batch */}
          <ImageListError
            kind="list"
            onRetry={() => {
              if (id) void fetchBatchImages(id);
            }}
          />

          {/* Image grid */}
          <ImageGrid batchId={id} />

          {/* A failed next page says so below the grid, where its scrolling stopped */}
          <ImageListError kind="more" />

          {/* Unified job list */}
          <JobList
            batchId={id!}
            refreshTrigger={runRefreshTrigger}
            onJobComplete={handleJobComplete}
          />
        </Box>

        {/* Right column: processing panel pinned to top */}
        <Box
          sx={{
            flex: isWide ? '0 0 400px' : '1 1 100%',
            position: isWide ? 'sticky' : 'static',
            // Below the toolbar, which stays at the top and is taller while more is in it
            top: isWide
              ? `calc(var(${HEADER_HEIGHT_VAR}, ${TITLEBAR_HEIGHT}px) + 16px)`
              : undefined,
            alignSelf: 'flex-start',
            maxHeight: isWide ? belowHeader(STATUSBAR_HEIGHT + 32) : undefined,
            overflow: isWide ? 'auto' : undefined,
            width: isWide ? undefined : '100%',
          }}
        >
          <BatchProcessingPanel
            images={items}
            imageCount={batch.image_count}
            isSubmitting={isSubmitting}
            hasActiveJob={hasActiveJob}
            onProcessAll={handleProcessAll}
          />
        </Box>
      </Box>

      {/* Confirm remove dialog */}
      <ConfirmDialog
        open={showDeleteDialog}
        title="Remove Images"
        message={`Remove ${selectedIds.size} selected images from this batch? The images will not be deleted from your library.`}
        confirmLabel="Remove"
        confirmColor="error"
        onConfirm={() => {
          setShowDeleteDialog(false);
          handleRemoveSelected();
        }}
        onCancel={() => setShowDeleteDialog(false)}
      />

      {/* Image picker dialog */}
      <ImagePickerDialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onConfirm={handleAddImages}
        excludeImageIds={new Set([...items.map((i) => i.id), ...memberIds])}
        title={`Add Images to "${batch.name}"`}
      />
    </Box>
  );
}
