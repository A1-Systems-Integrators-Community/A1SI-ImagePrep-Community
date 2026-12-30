// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useState } from 'react';
import {
  Box,
  CircularProgress,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Typography,
} from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';
import ImageIcon from '@mui/icons-material/Image';
import FolderZipIcon from '@mui/icons-material/FolderZip';
import DevicesIcon from '@mui/icons-material/Devices';
import ArrowRightIcon from '@mui/icons-material/ArrowRight';
import { saveDownload } from '@/utils/download';
import { useNotificationsStore } from '@/store/notifications';
import { downloadErrorDetail } from '@/utils/apiError';

interface DownloadMenuProps {
  /** Single image download context. */
  imageId?: string;
  /** Batch download context. */
  batchId?: string;
  /**
   * The image's processed variants (`outputs_count`). With none, "Download All Variants" is
   * disabled: the API answers 404 for an image never processed.
   */
  outputsCount?: number;
}

const PLATFORMS = [
  { key: 'linkedin', label: 'LinkedIn' },
  { key: 'twitter', label: 'Twitter / X' },
  { key: 'facebook', label: 'Facebook' },
  { key: 'instagram', label: 'Instagram' },
  { key: 'youtube', label: 'YouTube' },
] as const;

export default function DownloadMenu({ imageId, batchId, outputsCount }: DownloadMenuProps) {
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [platformAnchorEl, setPlatformAnchorEl] = useState<HTMLElement | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const addToast = useNotificationsStore((s) => s.addToast);
  const noVariants = outputsCount === 0;

  const handleOpen = (event: React.MouseEvent<HTMLElement>) => {
    event.stopPropagation();
    setAnchorEl(event.currentTarget);
  };

  const handleClose = () => {
    setAnchorEl(null);
    setPlatformAnchorEl(null);
  };

  /** Close the menu, show progress, and say why a download failed (the API's words, if any). */
  const runDownload = async (download: () => Promise<void>) => {
    setIsDownloading(true);
    handleClose();
    try {
      await download();
    } catch (err) {
      const detail = downloadErrorDetail(err);
      addToast({
        message: detail ? `Download failed: ${detail}` : 'Download failed. Try again.',
        severity: 'error',
      });
    } finally {
      setIsDownloading(false);
    }
  };

  const handleDownloadOriginal = () => {
    if (!imageId) return;
    return runDownload(() => saveDownload({ kind: 'image', id: imageId }));
  };

  const handleDownloadAllVariants = () => {
    if (!imageId) return;
    return runDownload(() => saveDownload({ kind: 'variants', id: imageId }));
  };

  const handleDownloadBatch = () => {
    if (!batchId) return;
    return runDownload(() => saveDownload({ kind: 'batch', id: batchId }));
  };

  const handlePlatformMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setPlatformAnchorEl(event.currentTarget);
  };

  const handlePlatformDownload = (platform: string) => {
    if (!batchId) return;
    return runDownload(() => saveDownload({ kind: 'platform', id: batchId, platform }));
  };

  return (
    <>
      <IconButton
        onClick={handleOpen}
        aria-label="Download options"
        disabled={isDownloading}
        size="small"
      >
        {isDownloading ? <CircularProgress size={20} /> : <DownloadIcon />}
      </IconButton>

      {/* Primary menu */}
      <Menu anchorEl={anchorEl} open={Boolean(anchorEl)} onClose={handleClose}>
        {imageId && (
          <MenuItem onClick={handleDownloadOriginal}>
            <ListItemIcon>
              <ImageIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>Download Original</ListItemText>
          </MenuItem>
        )}

        {imageId && (
          <MenuItem onClick={handleDownloadAllVariants} disabled={noVariants}>
            <ListItemIcon>
              <FolderZipIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText secondary={noVariants ? 'Process the image first' : undefined}>
              Download All Variants (ZIP)
            </ListItemText>
          </MenuItem>
        )}

        {batchId && (
          <MenuItem onClick={handleDownloadBatch}>
            <ListItemIcon>
              <FolderZipIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>Download Batch (ZIP)</ListItemText>
          </MenuItem>
        )}

        {batchId && (
          <MenuItem onClick={handlePlatformMenuOpen}>
            <ListItemIcon>
              <DevicesIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>Download for Platform</ListItemText>
            <ArrowRightIcon fontSize="small" sx={{ ml: 1, color: 'text.secondary' }} />
          </MenuItem>
        )}

        {!imageId && !batchId && (
          <MenuItem disabled>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              No download available
            </Typography>
          </MenuItem>
        )}
      </Menu>

      {/* Platform submenu */}
      <Menu
        anchorEl={platformAnchorEl}
        open={Boolean(platformAnchorEl)}
        onClose={() => setPlatformAnchorEl(null)}
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      >
        {PLATFORMS.map((platform) => (
          <MenuItem key={platform.key} onClick={() => handlePlatformDownload(platform.key)}>
            <ListItemText>{platform.label}</ListItemText>
          </MenuItem>
        ))}
      </Menu>

      {/* Download progress indicator */}
      {isDownloading && (
        <Box
          sx={{
            position: 'fixed',
            bottom: 24,
            right: 24,
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            px: 2,
            py: 1,
            borderRadius: 1,
            backgroundColor: 'background.paper',
            boxShadow: 3,
            zIndex: 'snackbar',
          }}
        >
          <CircularProgress size={16} />
          <Typography variant="body2">Preparing download...</Typography>
        </Box>
      )}
    </>
  );
}
