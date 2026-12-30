// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/**
 * Format a byte count into a human-readable string (e.g. "4.2 MB").
 */
export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const index = Math.min(i, SIZE_UNITS.length - 1);
  const value = bytes / Math.pow(1024, index);
  return `${value.toFixed(index === 0 ? 0 : 1)} ${SIZE_UNITS[index]}`;
}

/**
 * Format dimensions as "WxH" string.
 */
export function formatDimensions(width: number | null, height: number | null): string {
  // Some images have no size until their thumbnails exist: show a dash, never "0x0" or "nullxnull".
  if (!width || !height) return '—';
  return `${width}x${height}`;
}

/**
 * Format an ISO date string to a locale-appropriate display string. A date-only string ("2026-12-01")
 * is that calendar day here: `new Date` would read it as UTC midnight, the day before anywhere west
 * of UTC.
 */
export function formatDate(isoString: string): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoString);
  const date = day
    ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]))
    : new Date(isoString);
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/**
 * Format an ISO date string to include time.
 */
export function formatDateTime(isoString: string): string {
  const date = new Date(isoString);
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Format a relative time string (e.g. "2 hours ago").
 */
export function formatRelativeTime(isoString: string): string {
  const date = new Date(isoString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSeconds = Math.floor(diffMs / 1000);
  const diffMinutes = Math.floor(diffSeconds / 60);
  const diffHours = Math.floor(diffMinutes / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffSeconds < 60) return 'Just now';
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 30) return `${diffDays}d ago`;
  return formatDate(isoString);
}

/**
 * Format the size difference between original and processed images.
 */
export function formatSizeDelta(
  originalBytes: number,
  processedBytes: number,
): { text: string; direction: 'increase' | 'decrease' | 'same' } {
  const delta = processedBytes - originalBytes;
  if (delta === 0) return { text: 'No change', direction: 'same' };
  const sign = delta > 0 ? '+' : '';
  const absDelta = formatFileSize(Math.abs(delta));
  if (originalBytes === 0) {
    return { text: `${sign}${absDelta}`, direction: delta > 0 ? 'increase' : 'decrease' };
  }
  const percent = ((delta / originalBytes) * 100).toFixed(1);
  return {
    text: `${sign}${absDelta} (${sign}${percent}%)`,
    direction: delta > 0 ? 'increase' : 'decrease',
  };
}

/** "45 s", "3 min", "1 h 5 min": a rough length of time, for estimates and ETAs. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const minutes = Math.round(s / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`;
}
