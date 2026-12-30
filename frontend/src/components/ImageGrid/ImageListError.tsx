// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Alert, AlertTitle, Button } from '@mui/material';
import { useImagesStore } from '@/store/images';

type ImageListErrorProps =
  /**
   * The list's own failure, above the grid. `onRetry` asks for the list again: the library's
   * `refetchImages`, a batch's `fetchBatchImages`.
   */
  | { kind: 'list'; onRetry: () => void }
  /**
   * A failed next page, below the grid: the grid scrolls in its own box, so an alert above it is
   * out of sight where loading stopped. Its Retry asks for that page again.
   */
  | { kind: 'more' };

/**
 * Says why the image list failed, with Retry, in the store's words (the API's `detail` when it
 * has one). A failed list (a 5xx, no answer) says so rather than passing for an empty one; a failed
 * next page keeps the loaded ones, and infinite scroll waits for its Retry.
 */
export default function ImageListError(props: ImageListErrorProps) {
  const { error, moreError, isLoading, fetchMore } = useImagesStore();

  const failure =
    props.kind === 'list'
      ? error && { title: 'Your images could not be loaded', reason: error, retry: props.onRetry }
      : moreError && {
          title: 'More images could not be loaded',
          reason: moreError,
          retry: () => void fetchMore(),
        };
  if (!failure) return null;

  return (
    <Alert
      severity="error"
      sx={props.kind === 'list' ? { mb: 2 } : { mt: 2 }}
      action={
        <Button color="inherit" size="small" disabled={isLoading} onClick={failure.retry}>
          Retry
        </Button>
      }
    >
      <AlertTitle>{failure.title}</AlertTitle>
      {failure.reason}
    </Alert>
  );
}
