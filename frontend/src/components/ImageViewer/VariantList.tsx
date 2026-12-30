// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState } from 'react';
import {
  Box,
  Card,
  CardActionArea,
  CardContent,
  CardMedia,
  IconButton,
  Tooltip,
  Typography,
} from '@mui/material';
import Grid from '@mui/material/Grid';
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import { listImageOutputs } from '@/api/endpoints';
import { formatFileSize, formatDimensions } from '@/utils/format';
import type { OutputImage } from '@/types';

interface VariantListProps {
  imageId: string;
  /** Called when user clicks a variant thumbnail to view it. */
  onSelectVariant: (variant: OutputImage) => void;
  /** Called when user clicks the compare icon on a variant. */
  onCompare: (variant: OutputImage) => void;
}

/**
 * Grid of all output variants for an image.
 * Shows thumbnail, label, dimensions, format, and file size for each variant.
 */
export default function VariantList({ imageId, onSelectVariant, onCompare }: VariantListProps) {
  const [variants, setVariants] = useState<OutputImage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- loading/error flags for an async fetch; the synchronous reset is the intended spinner UX and can't be derived without a data-fetching library. */
    setIsLoading(true);
    setError(null);
    /* eslint-enable react-hooks/set-state-in-effect */
    listImageOutputs(imageId)
      .then(({ data }) => {
        setVariants(data);
        setIsLoading(false);
      })
      .catch(() => {
        setError('Failed to load variants');
        setIsLoading(false);
      });
  }, [imageId]);

  if (isLoading) {
    return (
      <Box sx={{ py: 4, textAlign: 'center' }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Loading variants...
        </Typography>
      </Box>
    );
  }

  if (error) {
    return (
      <Box sx={{ py: 4, textAlign: 'center' }}>
        <Typography variant="body2" sx={{ color: 'error.main' }}>
          {error}
        </Typography>
      </Box>
    );
  }

  if (variants.length === 0) {
    return (
      <Box sx={{ py: 4, textAlign: 'center' }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          No processed variants yet. Process this image to create output variants.
        </Typography>
      </Box>
    );
  }

  return (
    <Box sx={{ p: 2 }}>
      <Grid container spacing={2}>
        {variants.map((variant) => (
          <Grid key={variant.id} size={{ xs: 6, sm: 4, md: 3 }}>
            <Card variant="outlined" sx={{ height: '100%' }}>
              <CardActionArea onClick={() => onSelectVariant(variant)}>
                <CardMedia
                  component="img"
                  image={variant.file_url ?? ''}
                  alt={variant.preset_label}
                  sx={{
                    height: 140,
                    objectFit: 'contain',
                    bgcolor: 'action.hover',
                  }}
                />
              </CardActionArea>
              <CardContent sx={{ py: 1, px: 1.5, '&:last-child': { pb: 1 } }}>
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" noWrap sx={{ fontWeight: 500 }}>
                      {variant.preset_label}
                    </Typography>
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {formatDimensions(variant.width, variant.height)} -{' '}
                      {variant.format.toUpperCase()}
                    </Typography>
                    <br />
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {formatFileSize(variant.file_size)}
                      {variant.quality > 0 && ` - Q${variant.quality}`}
                    </Typography>
                  </Box>
                  <Tooltip title="Compare with original">
                    <IconButton
                      size="small"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCompare(variant);
                      }}
                      aria-label={`Compare ${variant.preset_label} with original`}
                    >
                      <CompareArrowsIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Box>
              </CardContent>
            </Card>
          </Grid>
        ))}
      </Grid>
    </Box>
  );
}
