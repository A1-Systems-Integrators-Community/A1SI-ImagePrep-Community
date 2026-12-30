// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useCallback, useRef } from 'react';
import { Box, IconButton, Tooltip, Typography } from '@mui/material';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';
import FitScreenIcon from '@mui/icons-material/FitScreen';
import { useZoomPan } from '@/hooks/useZoomPan';

interface ImageViewerProps {
  src: string;
  alt?: string;
  /** Called when the image fails to load, which an expired link causes (`useLinkRefresh`). */
  onError?: () => void;
}

export default function ImageViewer({ src, alt, onError }: ImageViewerProps) {
  const { canvasRef, transform, loadImage, resetView, zoomIn, zoomOut } = useZoomPan();

  // The latest handler, so a new one doesn't load the image again.
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    loadImage(src, () => onErrorRef.current?.());
  }, [src, loadImage]);

  // Resize canvas to fill container
  const handleResize = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const parent = canvas.parentElement;
    if (!parent) return;
    canvas.width = parent.clientWidth;
    canvas.height = parent.clientHeight;
    resetView();
  }, [canvasRef, resetView]);

  useEffect(() => {
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [handleResize]);

  const zoomPercent = Math.round(transform.scale * 100);

  return (
    <Box
      sx={{
        position: 'relative',
        width: '100%',
        height: '100%',
        minHeight: 400,
        bgcolor: 'grey.900',
        overflow: 'hidden',
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          cursor: 'grab',
          touchAction: 'none',
        }}
        aria-label={alt ?? 'Image viewer'}
        role="img"
      />

      {/* Zoom controls */}
      <Box
        sx={{
          position: 'absolute',
          bottom: 16,
          right: 16,
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
          bgcolor: 'rgba(0, 0, 0, 0.6)',
          borderRadius: 2,
          px: 1,
          py: 0.5,
        }}
      >
        <Tooltip title="Zoom out">
          <IconButton size="small" onClick={zoomOut} sx={{ color: 'common.white' }}>
            <ZoomOutIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Typography
          variant="caption"
          sx={{ color: 'common.white', minWidth: 40, textAlign: 'center' }}
        >
          {zoomPercent}%
        </Typography>
        <Tooltip title="Zoom in">
          <IconButton size="small" onClick={zoomIn} sx={{ color: 'common.white' }}>
            <ZoomInIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Tooltip title="Fit to screen">
          <IconButton size="small" onClick={resetView} sx={{ color: 'common.white' }}>
            <FitScreenIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>
    </Box>
  );
}
