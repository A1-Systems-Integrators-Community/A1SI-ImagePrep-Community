// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';

interface CompareViewerProps {
  originalUrl: string;
  processedUrl: string;
  /** Called when either image fails to load, which an expired link causes (`useLinkRefresh`). */
  onImageError?: () => void;
}

/**
 * Before/after comparison viewer with a draggable vertical divider.
 * Uses clip-path: inset() to reveal/hide the processed image overlaying the original.
 */
export default function CompareViewer({
  originalUrl,
  processedUrl,
  onImageError,
}: CompareViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dividerPosition, setDividerPosition] = useState(50); // percentage
  const isDragging = useRef(false);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    isDragging.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!isDragging.current || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const percent = Math.max(0, Math.min(100, (x / rect.width) * 100));
    setDividerPosition(percent);
  }, []);

  const handlePointerUp = useCallback(() => {
    isDragging.current = false;
  }, []);

  return (
    <Box
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      sx={{
        position: 'relative',
        width: '100%',
        height: '100%',
        minHeight: 400,
        overflow: 'hidden',
        bgcolor: 'grey.900',
        cursor: 'col-resize',
        userSelect: 'none',
        touchAction: 'none',
      }}
    >
      {/* Processed image (full width, behind — right side) */}
      <Box
        component="img"
        src={processedUrl}
        alt="Processed"
        onError={onImageError}
        sx={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          pointerEvents: 'none',
        }}
      />

      {/* Original image (clipped — visible on the left side of divider) */}
      <Box
        component="img"
        src={originalUrl}
        alt="Original"
        onError={onImageError}
        sx={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          pointerEvents: 'none',
          clipPath: `inset(0 ${100 - dividerPosition}% 0 0)`,
        }}
      />

      {/* Divider handle */}
      <Box
        onPointerDown={handlePointerDown}
        sx={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: `${dividerPosition}%`,
          transform: 'translateX(-50%)',
          width: 4,
          bgcolor: 'common.white',
          cursor: 'col-resize',
          zIndex: 2,
          '&::before': {
            content: '""',
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            width: 32,
            height: 32,
            borderRadius: '50%',
            bgcolor: 'common.white',
            border: 2,
            borderColor: 'primary.main',
            boxShadow: 2,
          },
          // Wider invisible hit area for easier grabbing
          '&::after': {
            content: '""',
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: '50%',
            transform: 'translateX(-50%)',
            width: 24,
          },
        }}
      />

      {/* Labels */}
      <Box
        sx={{
          position: 'absolute',
          top: 12,
          left: 12,
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
          px: 1.5,
          py: 0.5,
          bgcolor: 'info.main',
          color: 'info.contrastText',
          borderRadius: 1,
          zIndex: 1,
          pointerEvents: 'none',
        }}
      >
        <ArrowBackIcon sx={{ fontSize: 16 }} />
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          Original
        </Typography>
      </Box>
      <Box
        sx={{
          position: 'absolute',
          top: 12,
          right: 12,
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
          px: 1.5,
          py: 0.5,
          bgcolor: 'success.main',
          color: 'success.contrastText',
          borderRadius: 1,
          zIndex: 1,
          pointerEvents: 'none',
        }}
      >
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          Processed
        </Typography>
        <ArrowForwardIcon sx={{ fontSize: 16 }} />
      </Box>
    </Box>
  );
}
