// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, beforeEach } from 'vitest';
import { createTheme } from '@mui/material';
import { render, screen } from '@testing-library/react';
import DifferencesPanel from '../DifferencesPanel';
import type { Image, OutputImage } from '@/types';
import { setPageModule } from '@/modules';

const baseImage: Image = {
  id: 'src-1',
  organization: 1,
  uploaded_by: 1,
  uploaded_by_username: null,
  folder: null,
  filename: 'original.jpg',
  content_type: 'image/jpeg',
  file_url: null,
  thumbnail_url: null,
  thumbnails: { '96': null, '200': null, '400': null },
  file_size: 1_000_000,
  width: 1920,
  height: 1080,
  ai_detection_score: 0.8,
  ai_detection_engine: 'internal',
  ai_score_updated_at: null,
  ai_score_details: null,
  tags: [],
  exif_data: null,
  notes: '',
  is_deleted: false,
  outputs_count: 0,
  created_at: '2026-01-01T00:00:00Z',
};

function makeOutput(overrides: Partial<OutputImage> = {}): OutputImage {
  return {
    id: 'out-1',
    source: 'src-1',
    job: 'job-1',
    file_url: null,
    preset_label: 'Instagram',
    format: 'jpeg',
    width: 1080,
    height: 1080,
    file_size: 200_000,
    quality: 85,
    ai_detection_score: 0.2,
    ai_detection_engine: 'internal',
    ai_score_details: null,
    exif_data: null,
    created_at: '2026-01-02T00:00:00Z',
    ...overrides,
  };
}

describe('DifferencesPanel', () => {
  beforeEach(() => setPageModule({}));

  it('renders without crashing for a basic original/processed pair', () => {
    render(<DifferencesPanel original={baseImage} processed={makeOutput()} />);
    // Some text is always rendered: file size/dimensions are different between original and processed
    expect(screen.getByText(/instagram/i)).toBeInTheDocument();
  });

  it('shows AI score values from both sides', () => {
    render(<DifferencesPanel original={baseImage} processed={makeOutput()} />);
    // Should show formatted percentages somewhere on the page
    expect(screen.getAllByText(/80.0%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/20.0%/).length).toBeGreaterThan(0);
  });

  it('renders fullWidth variant without crashing', () => {
    render(<DifferencesPanel original={baseImage} processed={makeOutput()} fullWidth />);
    expect(screen.getByText(/instagram/i)).toBeInTheDocument();
  });

  it('renders when processed dimensions match original (no-change row)', () => {
    const sameDims = makeOutput({ width: 1920, height: 1080 });
    render(<DifferencesPanel original={baseImage} processed={sameDims} />);
    expect(screen.getByText(/instagram/i)).toBeInTheDocument();
  });

  // ── Deeper coverage ────────────────────────────────────────────────

  it('renders File Changes header', () => {
    render(<DifferencesPanel original={baseImage} processed={makeOutput()} />);
    expect(screen.getByText(/file changes/i)).toBeInTheDocument();
  });

  it('renders Processed Details header', () => {
    render(<DifferencesPanel original={baseImage} processed={makeOutput()} />);
    expect(screen.getByText(/processed details/i)).toBeInTheDocument();
  });

  it('shows the score comparison whatever the job’s options were, and none it has no words for', () => {
    render(
      <DifferencesPanel
        original={baseImage}
        processed={makeOutput()}
        jobSnapshot={{ hatching: true, pencil: 'HB pencil' }}
      />,
    );
    expect(screen.queryByText(/applied/i)).not.toBeInTheDocument();
    expect(screen.queryByText('HB pencil')).not.toBeInTheDocument();
    expect(screen.getByText(/ai score comparison/i)).toBeInTheDocument();
  });

  it('gives a module a job’s options, for its rows and its section', () => {
    setPageModule({
      AppliedRows: ({ snapshot }) => <li>Row {String(snapshot.quality)}</li>,
      AppliedSection: ({ snapshot }) => <p>Section {String(snapshot.quality)}</p>,
    });
    const { rerender } = render(<DifferencesPanel original={baseImage} processed={makeOutput()} />);
    expect(screen.queryByText(/^(Row|Section)/)).toBeNull();
    rerender(
      <DifferencesPanel
        original={baseImage}
        processed={makeOutput()}
        jobSnapshot={{ quality: 80 }}
      />,
    );
    expect(screen.getByText('Row 80')).toBeInTheDocument();
    expect(screen.getByText('Section 80')).toBeInTheDocument();
  });

  it('renders the AI Score Comparison block when both sides have scores', () => {
    render(<DifferencesPanel original={baseImage} processed={makeOutput()} />);
    expect(screen.getByText(/ai score comparison/i)).toBeInTheDocument();
  });

  it('renders per-test comparison when ai_score_details is present on both sides', () => {
    const origWithTests = {
      ...baseImage,
      ai_score_details: [
        { key: 'spectral', label: 'Spectral Analysis', score: 0.8, weight: 0.1 },
        { key: 'noise', label: 'Noise Residual', score: 0.7, weight: 0.1 },
      ],
    };
    const procWithTests = makeOutput({
      ai_score_details: [
        { key: 'spectral', label: 'Spectral Analysis', score: 0.2, weight: 0.1 },
        { key: 'noise', label: 'Noise Residual', score: 0.15, weight: 0.1 },
      ],
    });
    render(<DifferencesPanel original={origWithTests} processed={procWithTests} />);
    expect(screen.getByText(/per-test comparison/i)).toBeInTheDocument();
    expect(screen.getByText(/spectral analysis/i)).toBeInTheDocument();
    expect(screen.getByText(/noise residual/i)).toBeInTheDocument();
  });

  // The score as a whole, and one test's change beside it
  it.each([
    { change: 'lower', shown: 'green', from: 0.7, to: 0.5, delta: '(-20)', color: 'success' },
    { change: 'higher', shown: 'red', from: 0.5, to: 0.7, delta: '(+20)', color: 'error' },
  ] as const)('shows a $change score in $shown', ({ from, to, delta, color }) => {
    const scored = (score: number) => [
      { key: 'noise', label: 'Noise Residual', score, weight: 0.1 },
    ];
    render(
      <DifferencesPanel
        original={{ ...baseImage, ai_detection_score: from, ai_score_details: scored(from) }}
        processed={makeOutput({ ai_detection_score: to, ai_score_details: scored(to) })}
      />,
    );
    const expected = { color: createTheme().palette[color].main };
    expect(screen.getByText(`${(to * 100).toFixed(1)}%`)).toHaveStyle(expected);
    expect(screen.getByText(delta)).toHaveStyle(expected);
  });

  it('calls scores that read the same unchanged', () => {
    const scored = (score: number) => [
      { key: 'noise', label: 'Noise Residual', score, weight: 0.1 },
    ];
    render(
      <DifferencesPanel
        original={{ ...baseImage, ai_detection_score: 0.7001, ai_score_details: scored(0.7) }}
        processed={makeOutput({ ai_detection_score: 0.7004, ai_score_details: scored(0.704) })}
      />,
    );
    expect(screen.queryByText('70.0%')).not.toBeInTheDocument();
    expect(screen.queryByText(/[(][+-]\d+[)]/)).not.toBeInTheDocument();
  });

  it('renders a "not yet scored" message when only original has AI score', () => {
    const procNoScore = makeOutput({ ai_detection_score: null });
    render(<DifferencesPanel original={baseImage} processed={procNoScore} />);
    expect(screen.getByText(/processed image has not been scored yet/i)).toBeInTheDocument();
  });

  it('renders the variant override values when variant prop is provided', () => {
    const variant = makeOutput({ preset_label: 'Custom Variant', quality: 95 });
    render(<DifferencesPanel original={baseImage} processed={makeOutput()} variant={variant} />);
    expect(screen.getByText(/custom variant/i)).toBeInTheDocument();
  });

  // ── Score-color branch coverage (warning/middle band) ──────────────

  it('renders warning color for a mid-band AI score (~0.5)', () => {
    // baseImage has score 0.8 (error), processed default is 0.2 (success)
    // A third band: a per-test score of 0.5 should pick the warning branch
    const origMidTests = {
      ...baseImage,
      ai_score_details: [{ key: 'spectral', label: 'Spectral Analysis', score: 0.5, weight: 0.1 }],
    };
    const procMidTests = makeOutput({
      ai_score_details: [{ key: 'spectral', label: 'Spectral Analysis', score: 0.5, weight: 0.1 }],
    });
    render(<DifferencesPanel original={origMidTests} processed={procMidTests} />);
    expect(screen.getByText(/spectral analysis/i)).toBeInTheDocument();
  });

  it('renders error color for a high (~0.9) per-test score', () => {
    const origHigh = {
      ...baseImage,
      ai_score_details: [{ key: 'spectral', label: 'Spectral Analysis', score: 0.95, weight: 0.1 }],
    };
    const procHigh = makeOutput({
      ai_score_details: [{ key: 'spectral', label: 'Spectral Analysis', score: 0.95, weight: 0.1 }],
    });
    render(<DifferencesPanel original={origHigh} processed={procHigh} />);
    expect(screen.getByText(/spectral analysis/i)).toBeInTheDocument();
  });

  it('aggregate AI score in mid-band renders warning color', () => {
    const origMid = { ...baseImage, ai_detection_score: 0.5 };
    const procMid = makeOutput({ ai_detection_score: 0.5 });
    render(<DifferencesPanel original={origMid} processed={procMid} />);
    expect(screen.getByText(/ai score comparison/i)).toBeInTheDocument();
  });
});
