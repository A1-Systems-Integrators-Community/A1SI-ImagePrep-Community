// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

let error: string | null = null;
let moreError: string | null = null;
let isLoading = false;
const fetchMore = vi.fn(() => Promise.resolve());

vi.mock('@/store/images', () => ({
  useImagesStore: () => ({ error, moreError, isLoading, fetchMore }),
}));

import ImageListError from '../ImageListError';

const THROTTLED = 'Request was throttled. Expected available in 9 seconds.';

describe('ImageListError', () => {
  beforeEach(() => {
    error = null;
    moreError = null;
    isLoading = false;
  });

  it('shows nothing while no request has failed', () => {
    render(
      <>
        <ImageListError kind="list" onRetry={vi.fn()} />
        <ImageListError kind="more" />
      </>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  describe('kind="list"', () => {
    it('says the list could not be loaded, with the reason, and Retry asks for the list again', () => {
      error = THROTTLED;
      const onRetry = vi.fn();
      render(<ImageListError kind="list" onRetry={onRetry} />);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Your images could not be loaded');
      expect(alert).toHaveTextContent(THROTTLED);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(onRetry).toHaveBeenCalledTimes(1);
      expect(fetchMore).not.toHaveBeenCalled();
    });

    it('says nothing about a failed next page (the alert below the grid does)', () => {
      moreError = THROTTLED;
      render(<ImageListError kind="list" onRetry={vi.fn()} />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  // Retry used to reload page 1, dropping the later pages.
  describe('kind="more"', () => {
    it('says more images could not be loaded, and Retry asks for the next page', () => {
      moreError = THROTTLED;
      render(<ImageListError kind="more" />);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('More images could not be loaded');
      expect(alert).toHaveTextContent(THROTTLED);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(fetchMore).toHaveBeenCalledTimes(1);
    });

    it('says nothing about a failed list (the alert above the grid does)', () => {
      error = THROTTLED;
      render(<ImageListError kind="more" />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('turns Retry off while the next page is being asked for again', () => {
      moreError = THROTTLED;
      isLoading = true;
      render(<ImageListError kind="more" />);
      expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled();
    });
  });
});
