// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Alert, Checkbox, FormControlLabel, Typography } from '@mui/material';
import type { EstimateState } from '@/hooks/useUpscaleEstimate';
import { formatDuration } from '@/utils/format';
import { endSentence } from '@/utils/upscaleHistory';

interface Props {
  state: EstimateState | null;
  acknowledged: boolean;
  onAcknowledge: (acknowledged: boolean) => void;
  /** The estimate covers the images the page has loaded, not the whole batch. */
  partial?: boolean;
}

/** What the upscale will take, shown before the job starts. Always labelled an estimate. */
export default function UpscaleEstimateNotice({
  state,
  acknowledged,
  onAcknowledge,
  partial = false,
}: Props) {
  if (!state) return null;
  if (state.status === 'loading') {
    return (
      <Alert severity="info" role="note">
        Estimating the upscale time…
      </Alert>
    );
  }
  if (state.status === 'error') {
    return (
      <Alert severity={state.code === 'output_too_large' ? 'error' : 'warning'} role="note">
        {state.code === 'output_too_large'
          ? state.message
          : `No time estimate for the upscale: ${state.message}`}
      </Alert>
    );
  }
  const { estimate } = state;
  const size = `${estimate.output_width.toLocaleString()} × ${estimate.output_height.toLocaleString()} px`;
  if (estimate.backend === 'lanczos') {
    return (
      <Alert severity="warning" role="note">
        <Typography variant="body2">
          The AI upscaler will not be used for the largest image:{' '}
          {endSentence(estimate.reason ?? 'it can’t run')} That image is enlarged with Lanczos
          instead (plain resampling, faster and softer), to {size}.
        </Typography>
        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={acknowledged}
              onChange={(event) => onAcknowledge(event.target.checked)}
            />
          }
          label="I understand, use Lanczos"
        />
      </Alert>
    );
  }
  return (
    <Alert severity="info" role="note">
      <Typography variant="body2" component="span">
        <strong>Estimate:</strong> about {formatDuration(estimate.seconds)} for the largest image (
        {formatDuration(estimate.seconds_min)} to {formatDuration(estimate.seconds_max)}),{' '}
        {estimate.tiles} tiles, {size}.{partial ? ' Based on the images loaded so far.' : ''}
        {estimate.calibrating
          ? ' Measuring this computer’s speed; the figure will be refined.'
          : estimate.calibrated
            ? ''
            : ' Not yet measured on this computer.'}
      </Typography>
    </Alert>
  );
}
