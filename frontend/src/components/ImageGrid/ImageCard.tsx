// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Box, Card, CardMedia, Checkbox, Chip, IconButton, Typography } from '@mui/material';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import ThumbnailPlaceholder from '@/components/common/ThumbnailPlaceholder';
import { thumbnailSrcSet } from '@/utils/thumbnails';
import type { Image } from '@/types';
import { formatDimensions } from '@/utils/format';

interface ImageCardProps {
  image: Image;
  isSelected: boolean;
  onSelect: (id: string, event: React.MouseEvent) => void;
  onCheckboxToggle: (id: string) => void;
  onClick: (id: string) => void;
  onContextMenu?: (id: string, anchorEl: HTMLElement) => void;
  /** Called when the thumbnail fails to load, which an expired link causes (`useImagesStore.refreshLinks`). */
  onThumbnailError?: () => void;
  size?: number;
}

export default function ImageCard({
  image,
  isSelected,
  onSelect,
  onCheckboxToggle,
  onClick,
  onContextMenu,
  onThumbnailError,
  size = 200,
}: ImageCardProps) {
  return (
    <Card
      sx={{
        position: 'relative',
        width: size,
        cursor: 'pointer',
        outline: isSelected ? 2 : 0,
        outlineColor: 'primary.main',
        outlineOffset: -2,
        transition: 'outline 0.15s ease, box-shadow 0.15s ease',
        '&:hover': {
          boxShadow: 3,
          '& .image-card-checkbox, & .image-card-menu': {
            opacity: 1,
          },
        },
      }}
      onClick={(e) => onSelect(image.id, e)}
      onDoubleClick={() => onClick(image.id)}
    >
      {/* Checkbox overlay */}
      <Box
        className="image-card-checkbox"
        sx={{
          position: 'absolute',
          top: 4,
          left: 4,
          zIndex: 1,
          opacity: isSelected ? 1 : 0,
          transition: 'opacity 0.15s ease',
        }}
        onClick={(e) => {
          e.stopPropagation();
          onCheckboxToggle(image.id);
        }}
      >
        <Checkbox
          checked={isSelected}
          size="small"
          sx={{
            p: 0.5,
            bgcolor: 'background.paper',
            borderRadius: 1,
            '&:hover': { bgcolor: 'background.paper' },
          }}
          slotProps={{ input: { 'aria-label': `Select ${image.filename}` } }}
        />
      </Box>

      {/* Three-dot menu overlay */}
      {onContextMenu && (
        <Box
          className="image-card-menu"
          sx={{
            position: 'absolute',
            top: 4,
            right: 4,
            zIndex: 1,
            opacity: 0,
            transition: 'opacity 0.15s ease',
          }}
        >
          <IconButton
            size="small"
            onClick={(e) => {
              e.stopPropagation();
              onContextMenu(image.id, e.currentTarget);
            }}
            sx={{
              p: 0.5,
              bgcolor: 'background.paper',
              borderRadius: 1,
              '&:hover': { bgcolor: 'background.paper' },
            }}
            aria-label={`Actions for ${image.filename}`}
          >
            <MoreVertIcon fontSize="small" />
          </IconButton>
        </Box>
      )}

      {/* Thumbnail */}
      {image.thumbnail_url ? (
        <CardMedia
          component="img"
          height={size}
          image={image.thumbnail_url}
          // The browser takes the smallest stored thumbnail that is sharp at the card's width.
          srcSet={thumbnailSrcSet(image)}
          sizes={`${size}px`}
          alt={image.filename}
          onError={onThumbnailError}
          sx={{ objectFit: 'cover' }}
        />
      ) : (
        <ThumbnailPlaceholder label={image.filename} height={size} />
      )}

      {/* Info overlay */}
      <Box sx={{ px: 1, py: 0.5, display: 'flex', alignItems: 'center', gap: 0.5 }}>
        <Typography
          variant="caption"
          noWrap
          sx={{ flex: 1, color: 'text.primary' }}
          title={image.filename}
        >
          {image.filename}
        </Typography>
        <Chip
          label={formatDimensions(image.width, image.height)}
          size="small"
          variant="outlined"
          sx={{ height: 20, fontSize: '0.65rem' }}
        />
      </Box>
    </Card>
  );
}
