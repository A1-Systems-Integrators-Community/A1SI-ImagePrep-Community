// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState } from 'react';
import { Box, Typography } from '@mui/material';
import * as api from '@/api/endpoints';

/** How many failed pictures are named; each name is a request, so the rest are only counted. */
const SHOWN = 10;

interface Failure {
  /** The picture's file name; null for a failure of the job itself. */
  name: string | null;
  error: string;
}

async function pictureName(id: string): Promise<string> {
  try {
    const { data } = await api.getImage(id);
    return data.filename;
  } catch (err) {
    const status = (err as { response?: { status?: number } }).response?.status;
    return status === 404 ? 'A deleted image' : 'An image';
  }
}

/**
 * Which pictures of a job failed, and why, from the job's `error_summary` (a batch's run list
 * doesn't carry it, so the job is fetched when its card is opened). `failed` is the job's count:
 * a running job that fails another picture is fetched again.
 */
export default function JobFailures({ jobId, failed }: { jobId: string; failed: number }) {
  const [loaded, setLoaded] = useState<{
    jobId: string;
    failures: Failure[] | null;
    more: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getJob(jobId)
      .then(async ({ data }) => {
        // An imported library's jobs carry whatever its bundle held: show only text.
        const entries = (data.error_summary ?? []).filter(
          (entry) => typeof entry?.error === 'string',
        );
        const failures = await Promise.all(
          entries.slice(0, SHOWN).map(async ({ image_id, error }) => ({
            name: image_id && image_id !== 'unknown' ? await pictureName(image_id) : null,
            error,
          })),
        );
        if (!cancelled) setLoaded({ jobId, failures, more: entries.length - failures.length });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ jobId, failures: null, more: 0 });
      });
    return () => {
      cancelled = true;
    };
  }, [jobId, failed]);

  const current = loaded?.jobId === jobId ? loaded : null;

  return (
    <Box sx={{ mb: 1 }}>
      <Typography
        variant="caption"
        sx={{ color: 'error.main', fontWeight: 600, display: 'block', mb: 0.5 }}
      >
        What failed:
      </Typography>
      {current === null && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
          Loading…
        </Typography>
      )}
      {current?.failures === null && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
          The reasons could not be loaded. Close and open the details to try again.
        </Typography>
      )}
      {current?.failures?.map((failure, i) => (
        <Typography
          key={i}
          variant="caption"
          sx={{ display: 'block', overflowWrap: 'anywhere', color: 'text.primary' }}
        >
          {failure.name === null ? failure.error : `${failure.name}: ${failure.error}`}
        </Typography>
      ))}
      {current !== null && current.more > 0 && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
          and {current.more} more
        </Typography>
      )}
    </Box>
  );
}
