// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Autocomplete,
  Box,
  Chip,
  CircularProgress,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItem,
  ListItemText,
  TextField,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import AddIcon from '@mui/icons-material/Add';
import { pageModule } from '@/modules';
import type { Batch, Image, Tag } from '@/types';
import { formatFileSize, formatDimensions, formatDateTime } from '@/utils/format';
import AiScorePanel from './AiScorePanel';
import DownloadMenu from '@/components/Downloads/DownloadMenu';
import TagCreateDialog from '@/components/common/TagCreateDialog';
import * as api from '@/api/endpoints';

/** The panel's width: the library's empty inspector takes the same, so a selection never moves the list. */
export const PANEL_WIDTH = 320;

/** The autocomplete's "+ Create" row: not a tag (the API's tag ids are integers), so its id is a marker. */
interface CreateTagOption {
  id: '__create__';
  name: string;
  color: string;
}
type TagOption = Tag | CreateTagOption;

function isCreateOption(option: TagOption): option is CreateTagOption {
  return option.id === '__create__';
}

interface AttributePanelProps {
  image: Image | null;
  open: boolean;
  onClose: () => void;
  availableTags?: Tag[];
  onImageUpdate?: (image: Image) => void;
  /**
   * The panel sits under the page's toolbar (the library), not beside it (the image page, where it reaches the
   * top of the window and keeps a band for the window buttons).
   */
  belowToolbar?: boolean;
}

interface AttributeRowProps {
  label: string;
  value: string | number | null | undefined;
}

function AttributeRow({ label, value }: AttributeRowProps) {
  if (value == null || value === '') return null;
  return (
    <ListItem sx={{ py: 0.5, px: 0 }}>
      <ListItemText
        primary={label}
        secondary={String(value)}
        slotProps={{
          primary: { variant: 'caption', sx: { color: 'text.secondary' } },
          secondary: { variant: 'body2', sx: { color: 'text.primary' } },
        }}
      />
    </ListItem>
  );
}

function contrastColor(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 128 ? '#000' : '#fff';
}

export default function AttributePanel({
  image,
  open,
  onClose,
  availableTags: propTags,
  onImageUpdate,
  belowToolbar = false,
}: AttributePanelProps) {
  const navigate = useNavigate();
  const [isScoring, setIsScoring] = useState(false);
  const [showTagInput, setShowTagInput] = useState(false);
  const [showTagCreate, setShowTagCreate] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  // The tags to offer: the caller's, else the organization's (fetched when the panel opens), plus
  // any created here. Derived, not copied into state, so a new `availableTags` shows at once.
  const [fetchedTags, setFetchedTags] = useState<Tag[]>([]);
  const [createdTags, setCreatedTags] = useState<Tag[]>([]);
  const ownTags = propTags && propTags.length > 0 ? propTags : null;
  const hasPropTags = ownTags !== null;
  const allTags = useMemo(() => {
    const base = ownTags ?? fetchedTags;
    return [...base, ...createdTags.filter((tag) => !base.some((t) => t.id === tag.id))];
  }, [ownTags, fetchedTags, createdTags]);

  useEffect(() => {
    if (hasPropTags || !open) return;
    let cancelled = false;
    api
      .listTags()
      .then(({ data }) => {
        if (!cancelled) setFetchedTags(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [hasPropTags, open]);

  // Batch memberships, kept with the image they belong to: loading until this image's arrive.
  const imageId = image?.id;
  // The handlers act on the image as it is when their request ends, not as it was when they started: a tag added
  // while a score runs must not be lost when the score lands
  const latest = useRef(image);
  useEffect(() => {
    latest.current = image;
  }, [image]);
  const [imageBatches, setImageBatches] = useState<{ imageId: string; batches: Batch[] } | null>(
    null,
  );
  useEffect(() => {
    if (!imageId || !open) return;
    let cancelled = false;
    const settle = (batches: Batch[]) => {
      if (!cancelled) setImageBatches({ imageId, batches });
    };
    api
      .getImageBatches(imageId)
      .then(({ data }) => settle(data))
      .catch(() => settle([]));
    return () => {
      cancelled = true;
    };
  }, [imageId, open]);
  const loadedForThisImage = imageBatches !== null && imageBatches.imageId === imageId;
  const batches = loadedForThisImage ? imageBatches.batches : [];
  const batchesLoading = open && !!imageId && !loadedForThisImage;

  const handleRescore = useCallback(async () => {
    if (!image) return;
    setIsScoring(true);
    try {
      const { data } = await api.scoreImage(image.id);
      onImageUpdate?.({
        ...(latest.current ?? image),
        ai_detection_score: data.score,
        ai_detection_engine: data.engine,
        ai_score_updated_at: data.updated_at,
        ai_score_details: data.tests,
      });
    } finally {
      setIsScoring(false);
    }
  }, [image, onImageUpdate]);

  const handleRemoveTag = useCallback(
    async (tagToRemove: Tag) => {
      if (!image) return;
      const current = latest.current ?? image;
      const updatedTagIds = current.tags.filter((t) => t.id !== tagToRemove.id).map((t) => t.id);
      try {
        const { data } = await api.updateImage(image.id, {
          tag_ids: updatedTagIds,
        });
        onImageUpdate?.(data);
      } catch {
        // Revert handled by caller via unchanged state
      }
    },
    [image, onImageUpdate],
  );

  const handleAddTag = useCallback(
    async (tag: Tag | null) => {
      if (!image || !tag) return;
      const current = latest.current ?? image;
      // Prevent duplicates
      if (current.tags.some((t) => t.id === tag.id)) return;
      const updatedTagIds = [...current.tags, tag].map((t) => t.id);
      try {
        const { data } = await api.updateImage(image.id, {
          tag_ids: updatedTagIds,
        });
        onImageUpdate?.(data);
      } catch {
        // Revert handled by caller via unchanged state
      }
      setShowTagInput(false);
    },
    [image, onImageUpdate],
  );

  const handleCreateTag = useCallback(
    async (name: string, color: string) => {
      try {
        const { data: newTag } = await api.createTag({ name, color });
        setCreatedTags((prev) => [...prev, newTag]);
        // Also add to the image
        if (image) {
          await handleAddTag(newTag);
        }
      } catch {
        // tag creation failed
      }
      setShowTagCreate(false);
      setNewTagName('');
    },
    [image, handleAddTag],
  );

  if (!image) return null;

  const exifEntries = image.exif_data ? Object.entries(image.exif_data) : [];
  const unusedTags = allTags.filter((tag) => !image.tags.some((t) => t.id === tag.id));

  return (
    <>
      <Drawer
        anchor="right"
        open={open}
        onClose={onClose}
        variant="persistent"
        sx={{
          width: open ? PANEL_WIDTH : 0,
          flexShrink: 0,
          '& .MuiDrawer-paper': {
            width: PANEL_WIDTH,
            position: 'relative',
            border: 'none',
            borderLeft: 1,
            borderColor: 'divider',
          },
        }}
      >
        {/* The panel reaches the top of the window: a band for the window buttons, in the toolbar's colour.
            Sticky, so a long panel never scrolls its text under them. */}
        {!belowToolbar && (
          <Box
            aria-hidden
            sx={{
              position: 'sticky',
              top: 0,
              zIndex: 1,
              flexShrink: 0,
              height: 'env(titlebar-area-height, 0px)',
              bgcolor: 'background.default',
              WebkitAppRegion: 'drag',
            }}
          />
        )}
        <Box sx={{ p: 2 }}>
          {/* Header with download */}
          <Box
            sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}
          >
            <Typography variant="h6">Details</Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <DownloadMenu imageId={image.id} outputsCount={image.outputs_count} />
              <IconButton size="small" onClick={onClose} aria-label="Close details panel">
                <CloseIcon fontSize="small" />
              </IconButton>
            </Box>
          </Box>

          {/* File info */}
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            File Information
          </Typography>
          <List dense disablePadding>
            <AttributeRow label="Filename" value={image.filename} />
            <AttributeRow label="Dimensions" value={formatDimensions(image.width, image.height)} />
            <AttributeRow label="File Size" value={formatFileSize(image.file_size)} />
            <AttributeRow label="Type" value={image.content_type} />
            <AttributeRow label="Added" value={formatDateTime(image.created_at)} />
          </List>

          <Divider sx={{ my: 2 }} />

          {/* Tags (User-defined) — above AI Detection Score */}
          <Box
            sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}
          >
            <Typography variant="subtitle2">Tags</Typography>
            <IconButton
              size="small"
              onClick={() => setShowTagInput((prev) => !prev)}
              aria-label="Add tag"
            >
              <AddIcon fontSize="small" />
            </IconButton>
          </Box>

          {image.tags.length > 0 ? (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mb: 1 }}>
              {image.tags.map((tag) => (
                <Chip
                  key={tag.id}
                  label={tag.name}
                  size="small"
                  onDelete={() => handleRemoveTag(tag)}
                  aria-label={`Remove tag ${tag.name}`}
                  sx={{
                    bgcolor: tag.color || '#6B7280',
                    color: contrastColor(tag.color || '#6B7280'),
                    '& .MuiChip-deleteIcon': {
                      color: contrastColor(tag.color || '#6B7280'),
                      opacity: 0.7,
                      '&:hover': { opacity: 1 },
                    },
                  }}
                />
              ))}
            </Box>
          ) : (
            <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
              No tags
            </Typography>
          )}

          {/* Inline tag autocomplete with creatable */}
          {showTagInput && (
            <Autocomplete
              size="small"
              freeSolo
              options={unusedTags as TagOption[]}
              getOptionLabel={(option) => (typeof option === 'string' ? option : option.name)}
              onChange={(_, value) => {
                if (typeof value === 'string') {
                  setNewTagName(value);
                  setShowTagCreate(true);
                } else if (value && isCreateOption(value)) {
                  // Extract the typed name from the synthetic "Create" option
                  const match = value.name.match(/\+ Create "(.+)"/);
                  setNewTagName(match ? match[1] : '');
                  setShowTagCreate(true);
                } else {
                  handleAddTag(value);
                }
              }}
              filterOptions={(options, params) => {
                const filtered = options.filter((o) =>
                  o.name.toLowerCase().includes(params.inputValue.toLowerCase()),
                );
                if (
                  params.inputValue !== '' &&
                  !filtered.some((o) => o.name.toLowerCase() === params.inputValue.toLowerCase())
                ) {
                  // Show a "Create" option
                  filtered.push({
                    id: '__create__',
                    name: `+ Create "${params.inputValue}"`,
                    color: '#6B7280',
                  });
                }
                return filtered;
              }}
              renderOption={(props, option) => {
                if (option.id === '__create__') {
                  return (
                    <li {...props} key="__create__">
                      <Typography variant="body2" color="primary">
                        {option.name}
                      </Typography>
                    </li>
                  );
                }
                return (
                  <li {...props} key={option.id}>
                    <Chip
                      size="small"
                      label={option.name}
                      sx={{
                        bgcolor: option.color || '#6B7280',
                        color: contrastColor(option.color || '#6B7280'),
                        mr: 1,
                        height: 20,
                      }}
                    />
                    {option.name}
                  </li>
                );
              }}
              renderInput={(params) => (
                <TextField
                  {...params}
                  placeholder="Add or create tag..."
                  autoFocus
                  variant="outlined"
                />
              )}
              sx={{ mb: 1 }}
            />
          )}

          <Divider sx={{ my: 2 }} />

          {/* AI Detection Score Panel */}
          <AiScorePanel
            score={image.ai_detection_score}
            engine={image.ai_detection_engine}
            updatedAt={image.ai_score_updated_at}
            testDetails={image.ai_score_details}
            onRescore={handleRescore}
            isScoring={isScoring}
            notScoredReason={pageModule.fileTypeWords?.(image)?.notScored}
          />

          {/* Batch memberships */}
          <Divider sx={{ my: 2 }} />
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            Batches
          </Typography>
          {batchesLoading ? (
            <CircularProgress size={16} />
          ) : batches.length > 0 ? (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mb: 1 }}>
              {batches.map((batch) => (
                <Chip
                  key={batch.id}
                  label={batch.name}
                  size="small"
                  clickable
                  onClick={() => navigate(`/batches/${batch.id}`)}
                  aria-label={`Go to batch ${batch.name}`}
                />
              ))}
            </Box>
          ) : (
            <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
              Not in any batches
            </Typography>
          )}

          {/* EXIF Tags */}
          {exifEntries.length > 0 && (
            <>
              <Divider sx={{ my: 2 }} />
              <Typography variant="subtitle2" sx={{ mb: 1 }}>
                EXIF Tags
              </Typography>
              <List dense disablePadding>
                {exifEntries.map(([key, value]) => (
                  <AttributeRow key={key} label={key} value={String(value)} />
                ))}
              </List>
            </>
          )}

          {/* Notes */}
          {image.notes && (
            <>
              <Divider sx={{ my: 2 }} />
              <Typography variant="subtitle2" sx={{ mb: 1 }}>
                Notes
              </Typography>
              <Typography variant="body2">{image.notes}</Typography>
            </>
          )}
        </Box>
      </Drawer>

      {/* Tag creation dialog */}
      <TagCreateDialog
        open={showTagCreate}
        initialName={newTagName}
        onConfirm={handleCreateTag}
        onCancel={() => {
          setShowTagCreate(false);
          setNewTagName('');
        }}
      />
    </>
  );
}
