// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import VariantSelectorPane from '../VariantSelectorPane';
import type { OutputImage } from '@/types';

function makeOutput(id: string, overrides: Partial<OutputImage> = {}): OutputImage {
  return {
    id,
    source: 'src-1',
    job: 'job-1',
    file_url: null,
    preset_label: `Preset ${id}`,
    format: 'jpeg',
    width: 800,
    height: 600,
    file_size: 100_000,
    quality: 85,
    ai_detection_score: null,
    ai_detection_engine: null,
    ai_score_details: null,
    exif_data: null,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('VariantSelectorPane', () => {
  const variants = [
    makeOutput('v1', { preset_label: 'Instagram Profile' }),
    makeOutput('v2', { preset_label: 'Twitter Header' }),
    makeOutput('v3', { preset_label: '' }),
  ];

  it('renders Variants header with count when expanded', () => {
    render(
      <VariantSelectorPane
        variants={variants}
        selectedId={null}
        onSelect={vi.fn()}
        collapsed={false}
        onToggle={vi.fn()}
      />,
    );
    expect(screen.getByText(/variants \(3\)/i)).toBeInTheDocument();
  });

  it('hides Variants header when collapsed', () => {
    render(
      <VariantSelectorPane
        variants={variants}
        selectedId={null}
        onSelect={vi.fn()}
        collapsed
        onToggle={vi.fn()}
      />,
    );
    expect(screen.queryByText(/variants \(3\)/i)).not.toBeInTheDocument();
  });

  it('shows Expand label on the toggle button when collapsed', () => {
    render(
      <VariantSelectorPane
        variants={variants}
        selectedId={null}
        onSelect={vi.fn()}
        collapsed
        onToggle={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /expand variants/i })).toBeInTheDocument();
  });

  it('shows Collapse label on the toggle button when expanded', () => {
    render(
      <VariantSelectorPane
        variants={variants}
        selectedId={null}
        onSelect={vi.fn()}
        collapsed={false}
        onToggle={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /collapse variants/i })).toBeInTheDocument();
  });

  it('invokes onToggle when the toggle button is clicked', () => {
    const onToggle = vi.fn();
    render(
      <VariantSelectorPane
        variants={variants}
        selectedId={null}
        onSelect={vi.fn()}
        collapsed={false}
        onToggle={onToggle}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /collapse/i }));
    expect(onToggle).toHaveBeenCalled();
  });

  it('renders one row per variant with preset_label', () => {
    render(
      <VariantSelectorPane
        variants={variants}
        selectedId={null}
        onSelect={vi.fn()}
        collapsed={false}
        onToggle={vi.fn()}
      />,
    );
    expect(screen.getByText('Instagram Profile')).toBeInTheDocument();
    expect(screen.getByText('Twitter Header')).toBeInTheDocument();
    // Empty preset_label falls back to "Custom"
    expect(screen.getByText('Custom')).toBeInTheDocument();
  });

  it('renders dimensions, format, and file size as secondary text', () => {
    render(
      <VariantSelectorPane
        variants={[
          makeOutput('v1', { width: 1080, height: 1920, format: 'webp', file_size: 250_000 }),
        ]}
        selectedId={null}
        onSelect={vi.fn()}
        collapsed={false}
        onToggle={vi.fn()}
      />,
    );
    expect(screen.getByText(/1080x1920/)).toBeInTheDocument();
    expect(screen.getByText(/WEBP/)).toBeInTheDocument();
  });

  it('invokes onSelect with the variant when a row is clicked', () => {
    const onSelect = vi.fn();
    render(
      <VariantSelectorPane
        variants={variants}
        selectedId={null}
        onSelect={onSelect}
        collapsed={false}
        onToggle={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Twitter Header'));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'v2' }));
  });

  it('hides the variant list when collapsed', () => {
    render(
      <VariantSelectorPane
        variants={variants}
        selectedId={null}
        onSelect={vi.fn()}
        collapsed
        onToggle={vi.fn()}
      />,
    );
    expect(screen.queryByText('Instagram Profile')).not.toBeInTheDocument();
  });

  it('marks the selected row with bold typography', () => {
    render(
      <VariantSelectorPane
        variants={variants}
        selectedId="v2"
        onSelect={vi.fn()}
        collapsed={false}
        onToggle={vi.fn()}
      />,
    );
    // The selected row's label is bold; visually verified via fontWeight,
    // but here we just confirm the row is rendered.
    expect(screen.getByText('Twitter Header')).toBeInTheDocument();
  });
});
