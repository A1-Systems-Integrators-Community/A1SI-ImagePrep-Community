// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  formatFileSize,
  formatDimensions,
  formatDate,
  formatDateTime,
  formatRelativeTime,
  formatSizeDelta,
} from '../format';

describe('formatFileSize', () => {
  it('returns "0 B" for zero bytes', () => {
    expect(formatFileSize(0)).toBe('0 B');
  });

  it('formats bytes without decimals', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1)).toBe('1 B');
  });

  it('formats kilobytes with one decimal', () => {
    expect(formatFileSize(1024)).toBe('1.0 KB');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(10240)).toBe('10.0 KB');
  });

  it('formats megabytes with one decimal', () => {
    expect(formatFileSize(1048576)).toBe('1.0 MB');
    expect(formatFileSize(4404019)).toBe('4.2 MB');
  });

  it('formats gigabytes with one decimal', () => {
    expect(formatFileSize(1073741824)).toBe('1.0 GB');
    expect(formatFileSize(2684354560)).toBe('2.5 GB');
  });

  it('formats terabytes with one decimal', () => {
    expect(formatFileSize(1099511627776)).toBe('1.0 TB');
  });

  it('clamps to TB for values beyond TB', () => {
    // 2 PB -- should still display as TB
    expect(formatFileSize(2 * 1099511627776 * 1024)).toBe('2048.0 TB');
  });
});

describe('formatDimensions', () => {
  it('formats width x height', () => {
    expect(formatDimensions(1920, 1080)).toBe('1920x1080');
  });

  it('handles small values', () => {
    expect(formatDimensions(1, 1)).toBe('1x1');
  });

  it('handles large values', () => {
    expect(formatDimensions(7680, 4320)).toBe('7680x4320');
  });

  it('shows a dash for a size not known yet (before the thumbnails are made)', () => {
    expect(formatDimensions(null, null)).toBe('—');
    expect(formatDimensions(0, 0)).toBe('—');
  });
});

describe('formatDate', () => {
  it('reads a date-only string as that calendar day, west of UTC too', () => {
    const tz = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      const options = { year: 'numeric', month: 'short', day: 'numeric' } as const;
      expect(formatDate('2026-12-01')).toBe(
        new Date(2026, 11, 1).toLocaleDateString(undefined, options),
      );
      // UTC midnight would be the evening of Nov 30 here
      expect(new Date('2026-12-01').getDate()).toBe(30);
    } finally {
      process.env.TZ = tz;
    }
  });

  it('formats an ISO date string', () => {
    const result = formatDate('2025-06-15T10:30:00Z');
    // Locale-dependent, but should contain year, month, and day
    expect(result).toContain('2025');
    expect(result).toContain('15');
  });

  it('formats another date', () => {
    // Use midday to avoid timezone boundary issues
    const result = formatDate('2024-01-15T12:00:00Z');
    expect(result).toContain('2024');
    expect(result).toContain('15');
  });
});

describe('formatDateTime', () => {
  it('includes time information', () => {
    const result = formatDateTime('2025-06-15T14:30:00Z');
    expect(result).toContain('2025');
    // Should contain time component -- exact format is locale-dependent
    expect(result.length).toBeGreaterThan(formatDate('2025-06-15T14:30:00Z').length);
  });
});

describe('formatRelativeTime', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns "Just now" for times less than 60 seconds ago', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-06-15T12:00:30Z'));
    expect(formatRelativeTime('2025-06-15T12:00:00Z')).toBe('Just now');
  });

  it('returns minutes ago for times less than 60 minutes ago', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-06-15T12:05:00Z'));
    expect(formatRelativeTime('2025-06-15T12:00:00Z')).toBe('5m ago');
  });

  it('returns hours ago for times less than 24 hours ago', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-06-15T15:00:00Z'));
    expect(formatRelativeTime('2025-06-15T12:00:00Z')).toBe('3h ago');
  });

  it('returns days ago for times less than 30 days ago', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-06-20T12:00:00Z'));
    expect(formatRelativeTime('2025-06-15T12:00:00Z')).toBe('5d ago');
  });

  it('falls back to formatted date for times 30+ days ago', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-08-15T12:00:00Z'));
    const result = formatRelativeTime('2025-06-15T12:00:00Z');
    // Should be a formatted date, not a relative string
    expect(result).not.toContain('ago');
    expect(result).toContain('2025');
  });
});

describe('formatSizeDelta', () => {
  it('returns "No change" with direction=same for equal sizes', () => {
    expect(formatSizeDelta(1000, 1000)).toEqual({ text: 'No change', direction: 'same' });
  });

  it('returns increase with + sign for larger processed', () => {
    const out = formatSizeDelta(1_000_000, 2_000_000);
    expect(out.direction).toBe('increase');
    expect(out.text).toContain('+');
    expect(out.text).toContain('+100.0%');
  });

  it('returns decrease for smaller processed', () => {
    const out = formatSizeDelta(2_000_000, 1_000_000);
    expect(out.direction).toBe('decrease');
    // delta is negative; absDelta (positive) is rendered; percent is "-50.0"
    expect(out.text).toContain('-50');
  });

  it('handles originalBytes=0 without divide-by-zero', () => {
    const out = formatSizeDelta(0, 500);
    expect(out.direction).toBe('increase');
    expect(out.text).toContain('+');
    // No percentage when original is 0
    expect(out.text).not.toContain('%');
  });
});
