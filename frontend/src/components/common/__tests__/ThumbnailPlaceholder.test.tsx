// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ThumbnailPlaceholder from '../ThumbnailPlaceholder';

describe('ThumbnailPlaceholder', () => {
  it('is announced as an image with its label, and loads nothing', () => {
    const { container } = render(<ThumbnailPlaceholder label="sunset.jpg" height={140} />);
    const placeholder = screen.getByRole('img', { name: 'sunset.jpg' });
    expect(placeholder.tagName).not.toBe('IMG');
    expect(container.querySelector('img')).toBeNull();
    // The icon inside is decoration, hidden from assistive technology.
    expect(placeholder.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('takes the size it is given', () => {
    render(<ThumbnailPlaceholder label="tiny.png" width={32} height={32} iconSize={18} />);
    const placeholder = screen.getByRole('img', { name: 'tiny.png' });
    expect(placeholder).toHaveStyle({ width: '32px', height: '32px' });
  });
});
