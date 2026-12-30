// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { STATUSBAR_HEIGHT, belowHeader } from '@/utils/windowFrame';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Box,
  CircularProgress,
  IconButton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TableSortLabel,
  Checkbox,
  Typography,
} from '@mui/material';
import CollectionsIcon from '@mui/icons-material/Collections';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import ImageCard from './ImageCard';
import ImageContextMenu from './ImageContextMenu';
import RenameDialog from './RenameDialog';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import ThumbnailPlaceholder from '@/components/common/ThumbnailPlaceholder';
import { thumbnailSrcSet } from '@/utils/thumbnails';
import { useVirtualGrid } from '@/hooks/useVirtualGrid';
import { useImageSelection } from '@/hooks/useImageSelection';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { usePendingThumbnails } from '@/hooks/usePendingThumbnails';
import { useImagesStore, shownSelection } from '@/store/images';
import { useAppStore } from '@/store/app';
import { useNotificationsStore } from '@/store/notifications';
import { pageModule } from '@/modules';
import { formatFileSize, formatDimensions, formatRelativeTime } from '@/utils/format';
import EmptyState from '@/components/common/EmptyState';
import DraggableImage from '@/components/DragDrop/DraggableImage';
import * as api from '@/api/endpoints';
import { apiErrorDetail } from '@/utils/apiError';

/** Between two cards, in px. */
const CARD_GAP = 16;
/** What a card (`ImageCard`) has below its picture: the line with the name and the size, and its border. */
const CARD_CAPTION = 30;

interface ImageGridProps {
  /** Optional batch ID context -- used for navigation */
  batchId?: string;
  /** When true, image cards are wrapped with DraggableImage for drag-and-drop */
  draggable?: boolean;
}

export default function ImageGrid({ batchId, draggable = false }: ImageGridProps) {
  const navigate = useNavigate();
  const { deleteNote = '' } = pageModule;
  const {
    items,
    isLoading,
    fetchMore,
    hasNext,
    error,
    moreError,
    refetchImages,
    fetchBatchImages,
    deselect,
    refreshLinks,
    applyThumbnails,
  } = useImagesStore();
  // Some new files have no thumbnail until a worker has made it: ask again until they do.
  usePendingThumbnails(items, applyThumbnails);
  const { batchViewMode, iconSize } = useAppStore();
  const addToast = useNotificationsStore((s) => s.addToast);
  const { selectedIds, handleSelect, handleCheckboxToggle, selectAll, clearSelection } =
    useImageSelection();

  // Delete confirmation: the context menu targets one image, Delete/Backspace the whole selection.
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteTargetIds, setDeleteTargetIds] = useState<string[]>([]);

  // Keyboard shortcuts
  useKeyboardShortcuts(
    useMemo(() => {
      // Only what the list shows: the selection is global, and may hold images of another list.
      const deleteSelection = () => {
        const shown = shownSelection(items, selectedIds);
        if (shown.length === 0) return;
        setDeleteTargetIds(shown);
        setDeleteConfirmOpen(true);
      };
      return [
        {
          shortcut: { key: 'Escape' },
          action: clearSelection,
        },
        {
          shortcut: { key: 'a', ctrl: true },
          action: selectAll,
        },
        {
          shortcut: { key: 'a', meta: true },
          action: selectAll,
        },
        {
          shortcut: { key: 'Delete' },
          action: deleteSelection,
        },
        {
          shortcut: { key: 'Backspace' },
          action: deleteSelection,
        },
      ];
    }, [clearSelection, selectAll, selectedIds, items]),
  );

  // Context menu state
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [menuImageId, setMenuImageId] = useState<string | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ id: string; filename: string } | null>(null);

  // List view sorting
  type SortKey = 'filename' | 'dimensions' | 'file_size' | 'created_at';
  const [sortKey, setSortKey] = useState<SortKey>('created_at');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');

  const handleSortClick = useCallback(
    (key: SortKey) => {
      setSortDirection((prev) => (sortKey === key ? (prev === 'asc' ? 'desc' : 'asc') : 'asc'));
      setSortKey(key);
    },
    [sortKey],
  );

  const handleContextMenu = useCallback((id: string, anchorEl: HTMLElement) => {
    setMenuAnchor(anchorEl);
    setMenuImageId(id);
  }, []);

  const handleCloseMenu = useCallback(() => {
    setMenuAnchor(null);
    setMenuImageId(null);
  }, []);

  const handleMenuView = useCallback(
    (id: string) => {
      if (batchId) {
        navigate(`/batches/${batchId}/images/${id}`);
      } else {
        navigate(`/images/${id}`);
      }
    },
    [batchId, navigate],
  );

  const handleMenuRename = useCallback(
    (id: string) => {
      const image = items.find((i) => i.id === id);
      if (image) {
        setRenameTarget({ id, filename: image.filename });
        setRenameOpen(true);
      }
    },
    [items],
  );

  const handleRenameConfirm = useCallback(
    async (newName: string) => {
      if (!renameTarget) return;
      try {
        await api.updateImage(renameTarget.id, { filename: newName });
        if (batchId) {
          fetchBatchImages(batchId);
        } else {
          refetchImages();
        }
        addToast({ message: 'Image renamed', severity: 'success' });
      } catch {
        addToast({ message: 'Failed to rename image', severity: 'error' });
      }
      setRenameOpen(false);
      setRenameTarget(null);
    },
    [renameTarget, batchId, refetchImages, fetchBatchImages, addToast],
  );

  const handleMenuDelete = useCallback((id: string) => {
    setDeleteTargetIds([id]);
    setDeleteConfirmOpen(true);
  }, []);

  // A second click on Confirm while the first delete runs does nothing.
  const deleting = useRef(false);

  const handleDeleteConfirm = useCallback(async () => {
    const ids = deleteTargetIds;
    if (ids.length === 0 || deleting.current) return;
    deleting.current = true;
    const single = ids.length === 1;
    try {
      let deletedCount = 1;
      if (single) {
        await api.deleteImage(ids[0]);
      } else {
        const { data } = await api.bulkDelete(ids);
        deletedCount = data?.deleted_count ?? ids.length;
      }
      // Deleted images leave the selection, so a later bulk delete never sends them again.
      deselect(ids);
      if (batchId) {
        fetchBatchImages(batchId);
      } else {
        refetchImages();
      }
      addToast({
        message: single ? 'Image deleted' : `Deleted ${deletedCount} images`,
        severity: 'success',
      });
    } catch (err) {
      // The API's reason when it has one (a bulk delete over 500 images, for one).
      const reason = apiErrorDetail(err);
      const failed = single ? 'Failed to delete image' : 'Failed to delete images';
      addToast({ message: reason ? `${failed}: ${reason}` : failed, severity: 'error' });
    } finally {
      deleting.current = false;
    }
    setDeleteConfirmOpen(false);
    setDeleteTargetIds([]);
  }, [deleteTargetIds, deselect, batchId, refetchImages, fetchBatchImages, addToast]);

  const cardSize = batchViewMode === 'icon' ? iconSize : 200;
  const [gridWidth, setGridWidth] = useState(1200);
  const columns =
    batchViewMode === 'list'
      ? 1
      : Math.max(1, Math.floor((gridWidth + CARD_GAP) / (cardSize + CARD_GAP)));

  const { containerRef, visibleRange, totalHeight, offsetTop, setOnEndReached } = useVirtualGrid({
    totalItems: items.length,
    columns,
    rowHeight: batchViewMode === 'list' ? 52 : cardSize + CARD_CAPTION + CARD_GAP,
    overscan: 3,
  });

  // How many cards fit in a row follows the grid's own width: the window's, the sidebar and the details panel
  const isEmpty = items.length === 0;
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (container.clientWidth > 0) setGridWidth(container.clientWidth);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef, batchViewMode, isEmpty]);

  // Connect infinite scroll. After a failed next page it waits for the alert's Retry
  // (`ImageListError`): each scroll to the end would ask the failing API again.
  useEffect(() => {
    if (hasNext && !moreError) {
      setOnEndReached(() => {
        fetchMore();
      });
    } else {
      setOnEndReached(null);
    }
  }, [hasNext, moreError, fetchMore, setOnEndReached]);

  const visibleItems = useMemo(
    () => items.slice(visibleRange.start, visibleRange.end),
    [items, visibleRange],
  );

  // Sorted items for list view (client-side sort)
  const sortedListItems = useMemo(() => {
    if (batchViewMode !== 'list') return visibleItems;
    const sorted = [...visibleItems];
    sorted.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'filename':
          cmp = a.filename.localeCompare(b.filename);
          break;
        case 'dimensions':
          // An image without its size yet sorts as the smallest.
          cmp = (a.width ?? 0) * (a.height ?? 0) - (b.width ?? 0) * (b.height ?? 0);
          break;
        case 'file_size':
          cmp = a.file_size - b.file_size;
          break;
        case 'created_at':
          cmp = a.created_at.localeCompare(b.created_at);
          break;
      }
      return sortDirection === 'asc' ? cmp : -cmp;
    });
    return sorted;
  }, [visibleItems, batchViewMode, sortKey, sortDirection]);

  const handleImageClick = useCallback(
    (id: string) => {
      if (batchId) {
        navigate(`/batches/${batchId}/images/${id}`);
      } else {
        navigate(`/images/${id}`);
      }
    },
    [batchId, navigate],
  );

  if (!isLoading && items.length === 0) {
    // A failed list isn't an empty one: the page's alert (`ImageListError`) says why.
    if (error) return null;
    return (
      <EmptyState
        icon={<CollectionsIcon sx={{ fontSize: 64 }} />}
        title="No images yet"
        description="Import images or add them to this batch to get started."
      />
    );
  }

  // Shared dialogs rendered once regardless of view mode
  const sharedDialogs = (
    <>
      <ImageContextMenu
        anchorEl={menuAnchor}
        imageId={menuImageId}
        onClose={handleCloseMenu}
        onView={handleMenuView}
        onRename={handleMenuRename}
        onDelete={handleMenuDelete}
      />
      <RenameDialog
        open={renameOpen}
        currentName={renameTarget?.filename ?? ''}
        onConfirm={handleRenameConfirm}
        onCancel={() => {
          setRenameOpen(false);
          setRenameTarget(null);
        }}
      />
      <ConfirmDialog
        open={deleteConfirmOpen}
        title={deleteTargetIds.length > 1 ? 'Delete Images' : 'Delete Image'}
        message={
          deleteTargetIds.length > 1
            ? `Delete ${deleteTargetIds.length} selected images? They move to Recently deleted, where you can restore them for 30 days.${deleteNote}`
            : `Delete this image? It moves to Recently deleted, where you can restore it for 30 days.${deleteNote}`
        }
        confirmLabel="Delete"
        confirmColor="error"
        onConfirm={handleDeleteConfirm}
        onCancel={() => {
          setDeleteConfirmOpen(false);
          setDeleteTargetIds([]);
        }}
      />
    </>
  );

  // List view mode
  if (batchViewMode === 'list') {
    return (
      <>
        <Box
          ref={containerRef}
          sx={{ overflow: 'auto', maxHeight: belowHeader(192 + STATUSBAR_HEIGHT) }}
        >
          <Table size="small" stickyHeader>
            <TableHead>
              <TableRow>
                <TableCell padding="checkbox">
                  <Checkbox
                    checked={selectedIds.size === items.length && items.length > 0}
                    indeterminate={selectedIds.size > 0 && selectedIds.size < items.length}
                    onChange={() => {
                      if (selectedIds.size === items.length) {
                        clearSelection();
                      } else {
                        selectAll();
                      }
                    }}
                    slotProps={{ input: { 'aria-label': 'Select all images' } }}
                  />
                </TableCell>
                <TableCell sortDirection={sortKey === 'filename' ? sortDirection : false}>
                  <TableSortLabel
                    active={sortKey === 'filename'}
                    direction={sortKey === 'filename' ? sortDirection : 'asc'}
                    onClick={() => handleSortClick('filename')}
                  >
                    Filename
                  </TableSortLabel>
                </TableCell>
                <TableCell sortDirection={sortKey === 'dimensions' ? sortDirection : false}>
                  <TableSortLabel
                    active={sortKey === 'dimensions'}
                    direction={sortKey === 'dimensions' ? sortDirection : 'asc'}
                    onClick={() => handleSortClick('dimensions')}
                  >
                    Dimensions
                  </TableSortLabel>
                </TableCell>
                <TableCell sortDirection={sortKey === 'file_size' ? sortDirection : false}>
                  <TableSortLabel
                    active={sortKey === 'file_size'}
                    direction={sortKey === 'file_size' ? sortDirection : 'asc'}
                    onClick={() => handleSortClick('file_size')}
                  >
                    Size
                  </TableSortLabel>
                </TableCell>
                <TableCell sortDirection={sortKey === 'created_at' ? sortDirection : false}>
                  <TableSortLabel
                    active={sortKey === 'created_at'}
                    direction={sortKey === 'created_at' ? sortDirection : 'asc'}
                    onClick={() => handleSortClick('created_at')}
                  >
                    Added
                  </TableSortLabel>
                </TableCell>
                <TableCell padding="checkbox" />
              </TableRow>
            </TableHead>
            <TableBody>
              {sortedListItems.map((image) => (
                <TableRow
                  key={image.id}
                  hover
                  selected={selectedIds.has(image.id)}
                  onClick={(e) => handleSelect(image.id, e)}
                  onDoubleClick={() => handleImageClick(image.id)}
                  sx={{ cursor: 'pointer' }}
                >
                  <TableCell padding="checkbox">
                    <Checkbox
                      checked={selectedIds.has(image.id)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => handleCheckboxToggle(image.id)}
                      slotProps={{ input: { 'aria-label': `Select ${image.filename}` } }}
                    />
                  </TableCell>
                  <TableCell>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      {image.thumbnail_url ? (
                        <Box
                          component="img"
                          src={image.thumbnail_url}
                          srcSet={thumbnailSrcSet(image)}
                          sizes="32px"
                          alt={image.filename}
                          onError={refreshLinks}
                          sx={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 0.5 }}
                        />
                      ) : (
                        <ThumbnailPlaceholder
                          label={image.filename}
                          width={32}
                          height={32}
                          iconSize={18}
                        />
                      )}
                      <Typography variant="body2" noWrap>
                        {image.filename}
                      </Typography>
                    </Box>
                  </TableCell>
                  <TableCell>{formatDimensions(image.width, image.height)}</TableCell>
                  <TableCell>{formatFileSize(image.file_size)}</TableCell>
                  <TableCell>{formatRelativeTime(image.created_at)}</TableCell>
                  <TableCell padding="checkbox">
                    <IconButton
                      size="small"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleContextMenu(image.id, e.currentTarget);
                      }}
                      aria-label={`Actions for ${image.filename}`}
                    >
                      <MoreVertIcon fontSize="small" />
                    </IconButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {isLoading && (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
              <CircularProgress size={24} />
            </Box>
          )}
        </Box>
        {sharedDialogs}
      </>
    );
  }

  // Grid / Icon view mode
  return (
    <>
      <Box
        ref={containerRef}
        sx={{
          overflow: 'auto',
          maxHeight: belowHeader(192 + STATUSBAR_HEIGHT),
          position: 'relative',
        }}
      >
        {/* Virtual spacer */}
        <Box sx={{ height: totalHeight, position: 'relative' }}>
          <Box
            sx={{
              position: 'absolute',
              top: offsetTop,
              left: 0,
              right: 0,
              display: 'flex',
              flexWrap: 'wrap',
              gap: `${CARD_GAP}px`,
            }}
          >
            {visibleItems.map((image) => {
              const card = (
                <ImageCard
                  key={image.id}
                  image={image}
                  isSelected={selectedIds.has(image.id)}
                  onSelect={handleSelect}
                  onCheckboxToggle={handleCheckboxToggle}
                  onClick={handleImageClick}
                  onContextMenu={handleContextMenu}
                  onThumbnailError={refreshLinks}
                  size={cardSize}
                />
              );
              return draggable ? (
                <DraggableImage key={image.id} imageId={image.id}>
                  {card}
                </DraggableImage>
              ) : (
                card
              );
            })}
          </Box>
        </Box>
        {isLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
            <CircularProgress size={24} />
          </Box>
        )}
      </Box>
      {sharedDialogs}
    </>
  );
}
