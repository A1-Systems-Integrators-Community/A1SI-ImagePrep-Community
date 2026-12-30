// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, CircularProgress, Divider, Paper, Typography } from '@mui/material';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import OptionSetEditor, { type OptionSetEditorHandle } from './OptionSetEditor';
import { useProcessingStore } from '@/store/processing';
import { useNotificationsStore } from '@/store/notifications';
import { useOptionsCheck } from '@/modules';
import { estimateBlocks, useUpscaleEstimate } from '@/hooks/useUpscaleEstimate';
import { largestUpscaleInput } from '@/utils/upscaleInput';
import UpscaleEstimateNotice from './UpscaleEstimateNotice';

interface BatchProcessingPanelProps {
  /**
   * Images in the batch as the API counts them for a job (`image_count`), not as many as the page
   * has loaded: the button names it, and the upscale estimate says when it saw only part of them.
   */
  imageCount: number;
  /** The batch's images as loaded, for the upscale estimate's input size. */
  images?: { width: number | null; height: number | null }[];
  isSubmitting: boolean;
  hasActiveJob: boolean;
  /** Sends the job with the store's options; called only once the editor has checked them. */
  onProcessAll: () => void | Promise<void>;
}

export default function BatchProcessingPanel({
  imageCount,
  images = [],
  isSubmitting,
  hasActiveJob,
  onProcessAll,
}: BatchProcessingPanelProps) {
  const currentOptions = useProcessingStore((s) => s.currentOptions);
  // Something wrong with the options that the form's own rules don't see, known before a click
  const problem = useOptionsCheck(currentOptions);

  // The upscale: its input is the largest image after the job's resize; the estimate is asked before the start.
  const scale = currentOptions.upscale_scale;
  const input = useMemo(
    () => (scale ? largestUpscaleInput(images, currentOptions) : null),
    [scale, images, currentOptions],
  );
  const estimate = useUpscaleEstimate(input, scale);
  // A Lanczos fallback is acknowledged for one input and scale only.
  const [acknowledgedKey, setAcknowledgedKey] = useState<string | null>(null);
  const acknowledged = estimate !== null && acknowledgedKey === estimate.key;
  const estimateBlocked = estimateBlocks(estimate, acknowledged);

  const isDisabled =
    estimateBlocked || isSubmitting || hasActiveJob || imageCount === 0 || problem !== null;

  const addToast = useNotificationsStore((s) => s.addToast);
  const editor = useRef<OptionSetEditorHandle>(null);
  const busy = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The button stays on while an option is invalid: a click runs the editor's schema, which shows
  // each message and focuses the first field, and sends nothing. `busy` keeps a second click, before
  // the first one's check and job are through, from sending a second job; a panel left while the
  // check ran sends nothing.
  const handleProcessAll = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const valid = await editor.current?.validate();
      if (valid && mounted.current) await onProcessAll();
    } catch (error) {
      // onProcessAll reports the API's refusals itself; this is anything it or the check didn't.
      // The toast says nothing about the cause, so the console keeps it.
      console.error('Process All failed', error);
      addToast({ message: 'Processing could not start. Try again.', severity: 'error' });
    } finally {
      busy.current = false;
    }
  };

  return (
    <Paper
      elevation={1}
      sx={{
        p: 2,
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
      }}
    >
      <Typography variant="h6">Processing Options</Typography>
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
        Configure processing settings below and click "Process All" to apply them to every image in
        this batch. Each run creates an immutable copy of the outputs with these settings.
      </Typography>

      <Divider />

      <OptionSetEditor ref={editor} />

      <Divider />

      {problem?.details}

      {estimate && (
        <UpscaleEstimateNotice
          state={estimate}
          acknowledged={acknowledged}
          onAcknowledge={(on) => setAcknowledgedKey(on ? estimate.key : null)}
          partial={images.length < imageCount}
        />
      )}

      {/* Process All button */}
      <Button
        variant="contained"
        color="primary"
        size="large"
        fullWidth
        startIcon={
          isSubmitting ? <CircularProgress size={20} color="inherit" /> : <PlayArrowIcon />
        }
        onClick={handleProcessAll}
        disabled={isDisabled}
        sx={{ py: 1.5, fontWeight: 600, fontSize: '1rem' }}
      >
        {isSubmitting || hasActiveJob
          ? 'Processing...'
          : estimateBlocked
            ? estimate?.status === 'loading'
              ? 'Estimating the upscale…'
              : 'Review the upscale notice'
            : (problem?.label ??
              (imageCount === 0
                ? 'No images to process'
                : `Process All (${imageCount} image${imageCount !== 1 ? 's' : ''})`))}
      </Button>
    </Paper>
  );
}
