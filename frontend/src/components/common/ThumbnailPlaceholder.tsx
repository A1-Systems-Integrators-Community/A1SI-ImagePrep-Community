// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Box } from '@mui/material';
import ImageOutlinedIcon from '@mui/icons-material/ImageOutlined';

interface ThumbnailPlaceholderProps {
  /** Read out in place of the image, like an `<img>`'s alt text. */
  label: string;
  width?: number | string;
  height: number | string;
  iconSize?: number;
}

/**
 * Stands in for the thumbnail of an image that has none (its `thumbnail_url` is null): a neutral icon in theme
 * colours instead of a broken image. Nothing loads, so nothing can fail or ask for fresh links.
 */
export default function ThumbnailPlaceholder({
  label,
  width = '100%',
  height,
  iconSize = 40,
}: ThumbnailPlaceholderProps) {
  return (
    <Box
      role="img"
      aria-label={label}
      sx={{
        width,
        height,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'action.hover',
        color: 'text.disabled',
      }}
    >
      <ImageOutlinedIcon sx={{ fontSize: iconSize }} />
    </Box>
  );
}
