// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AiScorePanel from '../AiScorePanel';
import { setPageModule } from '@/modules';
import type { AiTestResult } from '@/types';

vi.mock('@/utils/format', () => ({
  formatDateTime: (s: string) => s,
}));

const sampleTests: AiTestResult[] = [
  { key: 'spectral', label: 'Spectral analysis', score: 0.15, weight: 0.3 },
  { key: 'noise', label: 'Noise residual', score: 0.45, weight: 0.4 },
  { key: 'classifier', label: 'Neural classifier', score: 0.82, weight: 0.3 },
];

describe('AiScorePanel', () => {
  describe('an image that can’t be scored', () => {
    it('shows the reason, and neither a score nor a score button', () => {
      render(
        <AiScorePanel
          score={null}
          engine={null}
          updatedAt={null}
          testDetails={null}
          onRescore={vi.fn()}
          notScoredReason="This kind of file isn’t scored."
        />,
      );
      expect(screen.getByText('This kind of file isn’t scored.')).toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByText(/has not been scored yet/i)).not.toBeInTheDocument();
    });
  });

  describe('unscored state (score === null)', () => {
    it('shows "not been scored yet" message', () => {
      render(
        <AiScorePanel
          score={null}
          engine={null}
          updatedAt={null}
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      expect(screen.getByText(/has not been scored yet/i)).toBeInTheDocument();
    });

    it('shows a "Score Now" button', () => {
      render(
        <AiScorePanel
          score={null}
          engine={null}
          updatedAt={null}
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      expect(screen.getByRole('button', { name: /score now/i })).toBeInTheDocument();
    });

    it('shows "Scoring..." and disables the button when isScoring=true', () => {
      render(
        <AiScorePanel
          score={null}
          engine={null}
          updatedAt={null}
          testDetails={null}
          onRescore={vi.fn()}
          isScoring
        />,
      );
      const btn = screen.getByRole('button', { name: /scoring/i });
      expect(btn).toBeDisabled();
    });

    it('fires onRescore when "Score Now" is clicked', () => {
      const onRescore = vi.fn();
      render(
        <AiScorePanel
          score={null}
          engine={null}
          updatedAt={null}
          testDetails={null}
          onRescore={onRescore}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /score now/i }));
      expect(onRescore).toHaveBeenCalledOnce();
    });

    it('does NOT render the "AI Detection Score" heading inline gauge in unscored state', () => {
      render(
        <AiScorePanel
          score={null}
          engine={null}
          updatedAt={null}
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      // No meter role when unscored.
      expect(screen.queryByRole('meter')).toBeNull();
    });
  });

  describe('scored state', () => {
    it('renders the meter with correct aria-valuenow', () => {
      render(
        <AiScorePanel
          score={0.42}
          engine="heuristic-v2.1"
          updatedAt="2026-05-22T12:00:00Z"
          testDetails={sampleTests}
          onRescore={vi.fn()}
        />,
      );
      const meter = screen.getByRole('meter');
      expect(meter).toHaveAttribute('aria-valuenow', '0.42');
      expect(meter).toHaveAttribute('aria-valuemin', '0');
      expect(meter).toHaveAttribute('aria-valuemax', '1');
    });

    it('says that a low score does not rule a generated picture out', () => {
      render(
        <AiScorePanel
          score={0.15}
          engine="e"
          updatedAt="2026-05-22"
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      expect(screen.getByText('Low score')).toBeInTheDocument();
      expect(screen.getByText(/A generated image can score low too/)).toBeInTheDocument();
    });

    it('says that real photographs often score in the middle', () => {
      render(
        <AiScorePanel
          score={0.5}
          engine="e"
          updatedAt="2026-05-22"
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      expect(screen.getByText('Mid-range score')).toBeInTheDocument();
      expect(screen.getByText(/Real photographs often score here/)).toBeInTheDocument();
    });

    it('says that a high score is no proof, and what else raises it', () => {
      render(
        <AiScorePanel
          score={0.85}
          engine="e"
          updatedAt="2026-05-22"
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      expect(screen.getByText('High score')).toBeInTheDocument();
      expect(
        screen.getByText(/Resizing and missing metadata raise the score too/),
      ).toBeInTheDocument();
    });

    it('puts a module’s note after its own words', () => {
      setPageModule({ ScoreNote: ({ score }) => <>{`Drawn at ${score}.`}</> });
      render(
        <AiScorePanel
          score={0.5}
          engine="e"
          updatedAt={null}
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      expect(
        screen.getByText(/^Real photographs often score here.* Drawn at 0\.5\.$/),
      ).toBeInTheDocument();
      setPageModule({});
    });

    it('renders the engine name when provided', () => {
      render(
        <AiScorePanel
          score={0.42}
          engine="heuristic-v2.1"
          updatedAt={null}
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      expect(screen.getByText(/heuristic-v2\.1/)).toBeInTheDocument();
    });

    it('renders the updatedAt timestamp when provided', () => {
      render(
        <AiScorePanel
          score={0.42}
          engine={null}
          updatedAt="2026-05-22T12:00:00Z"
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      expect(screen.getByText(/scored:/i)).toBeInTheDocument();
    });

    it('shows the percentage label inside the gauge', () => {
      render(
        <AiScorePanel
          score={0.42}
          engine={null}
          updatedAt={null}
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      // 0.42 → "42.0%" (the gauge renders 1 decimal)
      expect(screen.getByText('42.0%')).toBeInTheDocument();
    });

    it('shows a "Re-score" button (not "Score Now") when already scored', () => {
      render(
        <AiScorePanel
          score={0.42}
          engine={null}
          updatedAt={null}
          testDetails={null}
          onRescore={vi.fn()}
        />,
      );
      expect(screen.getByRole('button', { name: /re-score/i })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^score now$/i })).toBeNull();
    });

    it('fires onRescore when the Re-score button is clicked', () => {
      const onRescore = vi.fn();
      render(
        <AiScorePanel
          score={0.42}
          engine={null}
          updatedAt={null}
          testDetails={null}
          onRescore={onRescore}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /re-score/i }));
      expect(onRescore).toHaveBeenCalledOnce();
    });
  });

  describe('test breakdown', () => {
    it('shows a "Show test details" toggle when testDetails has entries', () => {
      render(
        <AiScorePanel
          score={0.42}
          engine={null}
          updatedAt={null}
          testDetails={sampleTests}
          onRescore={vi.fn()}
        />,
      );
      expect(
        screen.getByRole('button', { name: /show test details \(3 tests\)/i }),
      ).toBeInTheDocument();
    });

    it('does NOT show the toggle when testDetails is null or empty', () => {
      render(
        <AiScorePanel
          score={0.42}
          engine={null}
          updatedAt={null}
          testDetails={[]}
          onRescore={vi.fn()}
        />,
      );
      expect(screen.queryByRole('button', { name: /show test details/i })).toBeNull();
    });

    it('expands to show per-test rows when toggle is clicked', () => {
      render(
        <AiScorePanel
          score={0.42}
          engine={null}
          updatedAt={null}
          testDetails={sampleTests}
          onRescore={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /show test details/i }));
      expect(screen.getByText('Spectral analysis')).toBeInTheDocument();
      expect(screen.getByText('Noise residual')).toBeInTheDocument();
      expect(screen.getByText('Neural classifier')).toBeInTheDocument();
      // Toggle label flips to "Hide".
      expect(screen.getByRole('button', { name: /hide test details/i })).toBeInTheDocument();
    });
  });
});
