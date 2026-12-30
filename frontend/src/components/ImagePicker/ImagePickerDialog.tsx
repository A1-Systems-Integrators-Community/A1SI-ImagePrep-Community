// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Box,
  Button,
  Card,
  CardMedia,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  InputAdornment,
  TextField,
  Typography,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import * as api from '@/api/endpoints';
import ThumbnailPlaceholder from '@/components/common/ThumbnailPlaceholder';
import { thumbnailSrcSet } from '@/utils/thumbnails';
import { extractCursor } from '@/utils/pagination';
import type { Image } from '@/types';

interface ImagePickerDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (imageIds: string[]) => void;
  excludeImageIds?: Set<string>;
  title?: string;
}

export default function ImagePickerDialog({
  open,
  onClose,
  onConfirm,
  excludeImageIds = new Set(),
  title = 'Add Images',
}: ImagePickerDialogProps) {
  const [images, setImages] = useState<Image[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  // The next page and the search it belongs to: the box may already hold a newer term.
  const [next, setNext] = useState<{ cursor: string; term: string } | null>(null);
  // Numbers the requests, so a page that arrives after a newer request (or the dialog closing) is
  // dropped rather than appended to another search's pictures.
  const latest = useRef(0);

  const fetchImages = useCallback(async (searchTerm: string, nextCursor?: string) => {
    const request = ++latest.current;
    setIsLoading(true);
    try {
      const params: api.ImageListParams = {};
      if (searchTerm) params.search = searchTerm;
      if (nextCursor) params.cursor = nextCursor;
      const { data } = await api.listImages(params);
      if (request !== latest.current) return;
      if (nextCursor) {
        setImages((prev) => [...prev, ...data.results]);
      } else {
        setImages(data.results);
      }
      const cursor = extractCursor(data.next);
      setNext(cursor ? { cursor, term: searchTerm } : null);
    } catch {
      // Silently handle — user sees empty state
    } finally {
      if (request === latest.current) setIsLoading(false);
    }
  }, []);

  // Fetch images when dialog opens or search changes
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      fetchImages(search);
    }, 300);
    return () => {
      clearTimeout(timer);
      latest.current += 1;
    };
  }, [open, search, fetchImages]);

  // Reset when the dialog closes, while rendering rather than in an effect: React's pattern for
  // state that follows a prop, so the closed dialog never renders the old state first.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) {
      setSelectedIds(new Set());
      setSearch('');
      setImages([]);
      setNext(null);
      setIsLoading(false);
    }
  }

  const handleToggleSelect = useCallback(
    (id: string) => {
      if (excludeImageIds.has(id)) return;
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
    },
    [excludeImageIds],
  );

  const handleToggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const selectable = images.filter((img) => !excludeImageIds.has(img.id));
      const allSelected = selectable.length > 0 && selectable.every((img) => next.has(img.id));
      // Toggling only affects the currently-loaded selectable images; any
      // off-screen selections (e.g. from a prior search) are preserved.
      if (allSelected) {
        selectable.forEach((img) => next.delete(img.id));
      } else {
        selectable.forEach((img) => next.add(img.id));
      }
      return next;
    });
  }, [images, excludeImageIds]);

  const handleLoadMore = useCallback(() => {
    if (next && !isLoading) {
      fetchImages(next.term, next.cursor);
    }
  }, [next, isLoading, fetchImages]);

  const handleConfirm = useCallback(() => {
    onConfirm(Array.from(selectedIds));
  }, [selectedIds, onConfirm]);

  const selectableImages = images.filter((img) => !excludeImageIds.has(img.id));
  const excludedImages = images.filter((img) => excludeImageIds.has(img.id));

  const allSelectableSelected =
    selectableImages.length > 0 && selectableImages.every((img) => selectedIds.has(img.id));
  const someSelectableSelected = selectableImages.some((img) => selectedIds.has(img.id));

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="lg"
      fullWidth
      slotProps={{ paper: { sx: { height: '80vh' } } }}
    >
      <DialogTitle>{title}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}>
        {/* Search */}
        <TextField
          placeholder="Search images by filename..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          size="small"
          fullWidth
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            },
          }}
        />

        {/* Select-all toolbar */}
        {selectableImages.length > 0 && (
          <Box sx={{ display: 'flex', alignItems: 'center' }}>
            <FormControlLabel
              control={
                <Checkbox
                  size="small"
                  checked={allSelectableSelected}
                  indeterminate={someSelectableSelected && !allSelectableSelected}
                  onChange={handleToggleSelectAll}
                  slotProps={{ input: { 'aria-label': 'Select all images' } }}
                />
              }
              label={
                <Typography variant="body2">
                  {`Select all${next ? ' loaded' : ''} (${selectableImages.length})`}
                </Typography>
              }
            />
          </Box>
        )}

        {/* Image grid */}
        <Box
          sx={{
            flex: 1,
            overflow: 'auto',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 1.5,
            alignContent: 'flex-start',
          }}
        >
          {/* Selectable images */}
          {selectableImages.map((image) => {
            const isSelected = selectedIds.has(image.id);
            return (
              <Card
                key={image.id}
                onClick={() => handleToggleSelect(image.id)}
                sx={{
                  position: 'relative',
                  width: 140,
                  cursor: 'pointer',
                  outline: isSelected ? 2 : 0,
                  outlineColor: 'primary.main',
                  outlineOffset: -2,
                  transition: 'outline 0.15s ease',
                  '&:hover': { boxShadow: 3 },
                }}
              >
                <Box
                  sx={{
                    position: 'absolute',
                    top: 4,
                    left: 4,
                    zIndex: 1,
                  }}
                >
                  <Checkbox
                    checked={isSelected}
                    size="small"
                    sx={{
                      p: 0.5,
                      bgcolor: 'background.paper',
                      borderRadius: 1,
                    }}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => handleToggleSelect(image.id)}
                    slotProps={{ input: { 'aria-label': `Select ${image.filename}` } }}
                  />
                </Box>
                {image.thumbnail_url ? (
                  <CardMedia
                    component="img"
                    height={140}
                    image={image.thumbnail_url}
                    srcSet={thumbnailSrcSet(image)}
                    sizes="140px"
                    alt={image.filename}
                    sx={{ objectFit: 'cover' }}
                  />
                ) : (
                  <ThumbnailPlaceholder label={image.filename} height={140} />
                )}
                <Box sx={{ px: 0.5, py: 0.25 }}>
                  <Typography variant="caption" noWrap title={image.filename}>
                    {image.filename}
                  </Typography>
                </Box>
              </Card>
            );
          })}

          {/* Already-in-batch images shown grayed */}
          {excludedImages.map((image) => (
            <Card
              key={image.id}
              sx={{
                position: 'relative',
                width: 140,
                opacity: 0.4,
                cursor: 'not-allowed',
              }}
            >
              <Box
                sx={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  zIndex: 1,
                }}
              />
              {image.thumbnail_url ? (
                <CardMedia
                  component="img"
                  height={140}
                  image={image.thumbnail_url}
                  srcSet={thumbnailSrcSet(image)}
                  sizes="140px"
                  alt={image.filename}
                  sx={{ objectFit: 'cover' }}
                />
              ) : (
                <ThumbnailPlaceholder label={image.filename} height={140} />
              )}
              <Box sx={{ px: 0.5, py: 0.25 }}>
                <Typography variant="caption" noWrap sx={{ color: 'text.secondary' }}>
                  Already in batch
                </Typography>
              </Box>
            </Card>
          ))}

          {/* Empty state */}
          {!isLoading && images.length === 0 && (
            <Box sx={{ width: '100%', textAlign: 'center', py: 4 }}>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                {search ? 'No images match your search' : 'No images in your library'}
              </Typography>
            </Box>
          )}

          {/* Loading spinner */}
          {isLoading && (
            <Box sx={{ width: '100%', display: 'flex', justifyContent: 'center', py: 2 }}>
              <CircularProgress size={24} />
            </Box>
          )}
        </Box>

        {/* Load more */}
        {next && !isLoading && (
          <Box sx={{ textAlign: 'center' }}>
            <Button size="small" onClick={handleLoadMore}>
              Load More
            </Button>
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, justifyContent: 'space-between' }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {selectedIds.size} image{selectedIds.size !== 1 ? 's' : ''} selected
        </Typography>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="contained" onClick={handleConfirm} disabled={selectedIds.size === 0}>
            Add to Batch
          </Button>
        </Box>
      </DialogActions>
    </Dialog>
  );
}
