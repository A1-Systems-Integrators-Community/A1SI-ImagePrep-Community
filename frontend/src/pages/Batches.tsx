// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState, useCallback } from 'react';
import { listTags } from '@/api/endpoints';
import { filtersToListParams, hasActiveFilters } from '@/utils/imageFilters';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/store/auth';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Grid,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import CollectionsIcon from '@mui/icons-material/Collections';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import PageHeader from '@/components/common/PageHeader';
import ViewToggle from '@/components/ImageGrid/ViewToggle';
import EmptyState from '@/components/common/EmptyState';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import FilterBar, { type FilterValues } from '@/components/ImageGrid/FilterBar';
import DownloadMenu from '@/components/Downloads/DownloadMenu';
import { useBatchesStore } from '@/store/batches';
import { useCreateRequest } from '@/hooks/useCreateRequest';
import { useNotificationsStore } from '@/store/notifications';
import { formatRelativeTime } from '@/utils/format';
import { useAppStore } from '@/store/app';
import type { Batch, Tag } from '@/types';

export default function Batches() {
  const navigate = useNavigate();
  const orgId = useAuthStore((s) => s.orgId);
  const {
    items,
    hasNext,
    isLoading,
    error,
    listParams,
    fetchBatches,
    fetchMore,
    createBatch,
    deleteBatch,
    renameBatch,
    duplicateBatch,
  } = useBatchesStore();
  const addToast = useNotificationsStore((s) => s.addToast);
  const batchViewMode = useAppStore((s) => s.batchViewMode);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [createAsked, answerCreate] = useCreateRequest('batch');
  const [newBatchName, setNewBatchName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [availableTags, setAvailableTags] = useState<Tag[]>([]);
  // A filter is set: an empty list then means no match, not that there are no batches.
  const [isFiltering, setIsFiltering] = useState(false);

  // Context menu state
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [menuBatch, setMenuBatch] = useState<Batch | null>(null);

  // Rename dialog state
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameName, setRenameName] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);
  const [isDuplicating, setIsDuplicating] = useState(false);

  // Delete confirmation state
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  useEffect(() => {
    if (orgId) {
      fetchBatches();
    }
  }, [orgId, fetchBatches]);

  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    listTags()
      .then(({ data }) => {
        if (!cancelled) setAvailableTags(data);
      })
      // Without them the Tags filter offers nothing; the rest of the page works.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  const handleFilterChange = useCallback(
    (filters: FilterValues) => {
      setIsFiltering(hasActiveFilters(filters));
      fetchBatches(filtersToListParams(filters));
    },
    [fetchBatches],
  );

  const closeCreateDialog = () => {
    setShowCreateDialog(false);
    setNewBatchName('');
    answerCreate();
  };

  const handleLoadMore = useCallback(async () => {
    await fetchMore();
    if (useBatchesStore.getState().error) {
      addToast({ message: 'More batches could not be loaded', severity: 'error' });
    }
  }, [fetchMore, addToast]);

  const handleMenuOpen = useCallback((e: React.MouseEvent<HTMLElement>, batch: Batch) => {
    e.stopPropagation();
    setMenuAnchor(e.currentTarget);
    setMenuBatch(batch);
  }, []);

  const handleMenuClose = useCallback(() => {
    setMenuAnchor(null);
    setMenuBatch(null);
  }, []);

  const handleRenameOpen = useCallback(() => {
    if (menuBatch) {
      setRenameName(menuBatch.name);
      setRenameDialogOpen(true);
    }
    setMenuAnchor(null);
  }, [menuBatch]);

  const handleRenameConfirm = useCallback(async () => {
    if (!menuBatch || !renameName.trim() || isRenaming) return;
    setIsRenaming(true);
    try {
      await renameBatch(menuBatch.id, renameName.trim());
      addToast({ message: 'Batch renamed', severity: 'success' });
    } catch {
      addToast({ message: 'Failed to rename batch', severity: 'error' });
    } finally {
      setIsRenaming(false);
    }
    setRenameDialogOpen(false);
    setMenuBatch(null);
  }, [menuBatch, renameName, isRenaming, renameBatch, addToast]);

  const handleDuplicate = useCallback(async () => {
    if (!menuBatch || isDuplicating) return;
    setIsDuplicating(true);
    setMenuAnchor(null);
    try {
      const newBatch = await duplicateBatch(menuBatch.id);
      addToast({ message: `Batch duplicated as "${newBatch.name}"`, severity: 'success' });
    } catch {
      addToast({ message: 'Failed to duplicate batch', severity: 'error' });
    } finally {
      setIsDuplicating(false);
    }
    setMenuBatch(null);
  }, [menuBatch, isDuplicating, duplicateBatch, addToast]);

  const handleDeleteOpen = useCallback(() => {
    setDeleteDialogOpen(true);
    setMenuAnchor(null);
  }, []);

  const handleDeleteConfirm = useCallback(async () => {
    if (!menuBatch) return;
    try {
      await deleteBatch(menuBatch.id);
      addToast({ message: 'Batch deleted', severity: 'success' });
    } catch {
      addToast({ message: 'Failed to delete batch', severity: 'error' });
    }
    setDeleteDialogOpen(false);
    setMenuBatch(null);
  }, [menuBatch, deleteBatch, addToast]);

  // Nothing to show: because the request failed, because a filter matched nothing, or because
  // there are no batches.
  const listFailed = !isLoading && items.length === 0 && Boolean(error);
  const isEmpty = !isLoading && items.length === 0 && !isFiltering && !listFailed;
  const noMatch = !isLoading && items.length === 0 && isFiltering && !listFailed;
  const hasRows = !isEmpty && !noMatch && !listFailed;

  return (
    <Box>
      <PageHeader
        title="Batches"
        actions={
          !isEmpty ? (
            <>
              <FilterBar
                availableTags={availableTags}
                onFilterChange={handleFilterChange}
                searchPlaceholder="Name or description..."
                searchLabel="Search batches"
              />
              <Button
                variant="contained"
                startIcon={<AddIcon />}
                onClick={() => setShowCreateDialog(true)}
              >
                Create Batch
              </Button>
            </>
          ) : undefined
        }
      />

      {/* Empty state */}
      {isEmpty && (
        <EmptyState
          icon={<CollectionsIcon sx={{ fontSize: 64 }} />}
          title="No batches yet"
          description="Create a batch to organize and process your images together."
          actionLabel="Create Batch"
          onAction={() => setShowCreateDialog(true)}
        />
      )}

      {listFailed && (
        <Alert
          severity="error"
          action={<Button onClick={() => fetchBatches(listParams)}>Retry</Button>}
        >
          Your batches could not be loaded.
        </Alert>
      )}

      {noMatch && (
        <Box sx={{ textAlign: 'center', py: 8 }}>
          <Typography variant="h6" sx={{ color: 'text.secondary', mb: 1 }}>
            No batches match these filters
          </Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            Change the search or the filters, or clear them.
          </Typography>
        </Box>
      )}

      {hasRows && (
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3 }}>
          <ViewToggle />
        </Box>
      )}

      {/* Batch list view */}
      {hasRows && batchViewMode === 'list' ? (
        <Card>
          {items.map((batch) => (
            // A row, not a button: it holds the download and actions buttons, and a button can't
            // contain buttons. The name is the row's link for keyboard and assistive technology.
            <CardContent
              key={batch.id}
              onClick={() => navigate(`/batches/${batch.id}`)}
              sx={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                borderBottom: 1,
                borderColor: 'divider',
                cursor: 'pointer',
                '&:hover': { bgcolor: 'action.hover' },
              }}
            >
              <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <Typography
                  component={RouterLink}
                  to={`/batches/${batch.id}`}
                  onClick={(e: React.MouseEvent) => e.stopPropagation()}
                  variant="body1"
                  sx={{ fontWeight: 500, color: 'text.primary', textDecoration: 'none' }}
                >
                  {batch.name}
                </Typography>
                {batch.description && (
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    {batch.description}
                  </Typography>
                )}
              </Box>
              <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexShrink: 0 }}>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {batch.image_count} images
                </Typography>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {formatRelativeTime(batch.created_at)}
                </Typography>
                <Box onClick={(e) => e.stopPropagation()}>
                  <DownloadMenu batchId={batch.id} />
                </Box>
                <IconButton
                  size="small"
                  onClick={(e) => handleMenuOpen(e, batch)}
                  aria-label="Batch actions"
                >
                  <MoreVertIcon fontSize="small" />
                </IconButton>
              </Box>
            </CardContent>
          ))}
        </Card>
      ) : hasRows ? (
        /* Batch grid view */
        <Grid container spacing={2}>
          {items.map((batch) => (
            <Grid key={batch.id} size={{ xs: 12, sm: 6, md: 4, lg: 3 }}>
              <Card
                sx={{ cursor: 'pointer', '&:hover': { boxShadow: 3 } }}
                onClick={() => navigate(`/batches/${batch.id}`)}
              >
                <CardContent>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                    <CollectionsIcon color="primary" />
                    {/* The card's onClick is a mouse shortcut; the name is the link keyboards reach */}
                    <Typography
                      component={RouterLink}
                      to={`/batches/${batch.id}`}
                      onClick={(e: React.MouseEvent) => e.stopPropagation()}
                      variant="subtitle1"
                      noWrap
                      sx={{
                        fontWeight: 500,
                        flexGrow: 1,
                        color: 'text.primary',
                        textDecoration: 'none',
                      }}
                    >
                      {batch.name}
                    </Typography>
                    <Box onClick={(e) => e.stopPropagation()}>
                      <DownloadMenu batchId={batch.id} />
                    </Box>
                    <IconButton
                      size="small"
                      onClick={(e) => handleMenuOpen(e, batch)}
                      aria-label="Batch actions"
                    >
                      <MoreVertIcon fontSize="small" />
                    </IconButton>
                  </Box>
                  {batch.description && (
                    <Typography variant="body2" noWrap sx={{ color: 'text.secondary' }}>
                      {batch.description}
                    </Typography>
                  )}
                  <Box
                    sx={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      mt: 2,
                    }}
                  >
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {batch.image_count} images
                    </Typography>
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {formatRelativeTime(batch.created_at)}
                    </Typography>
                  </Box>
                </CardContent>
              </Card>
            </Grid>
          ))}
        </Grid>
      ) : null}

      {/* The API pages the list 50 at a time */}
      {!isEmpty && hasNext && (
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 3 }}>
          <Button variant="outlined" onClick={handleLoadMore} disabled={isLoading}>
            Load More
          </Button>
        </Box>
      )}

      {/* Create batch dialog */}
      <Dialog
        open={showCreateDialog || createAsked}
        onClose={closeCreateDialog}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Create New Batch</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            label="Batch Name"
            fullWidth
            value={newBatchName}
            onChange={(e) => setNewBatchName(e.target.value)}
            sx={{ mt: 1 }}
            placeholder="e.g., Social Media Profile Photos"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={closeCreateDialog}>Cancel</Button>
          <Button
            variant="contained"
            disabled={!newBatchName.trim() || isCreating}
            onClick={async () => {
              setIsCreating(true);
              try {
                const batch = await createBatch({ name: newBatchName.trim() });
                closeCreateDialog();
                navigate(`/batches/${batch.id}`);
              } catch {
                addToast({ message: 'Failed to create batch', severity: 'error' });
              } finally {
                setIsCreating(false);
              }
            }}
          >
            {isCreating ? 'Creating...' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Batch context menu */}
      <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={handleMenuClose}>
        <MenuItem onClick={handleRenameOpen}>
          <ListItemIcon>
            <EditIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Rename</ListItemText>
        </MenuItem>
        <MenuItem onClick={handleDuplicate}>
          <ListItemIcon>
            <ContentCopyIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Duplicate</ListItemText>
        </MenuItem>
        <MenuItem onClick={handleDeleteOpen}>
          <ListItemIcon>
            <DeleteIcon fontSize="small" color="error" />
          </ListItemIcon>
          <ListItemText sx={{ color: 'error.main' }}>Delete</ListItemText>
        </MenuItem>
      </Menu>

      {/* Rename dialog */}
      <Dialog
        open={renameDialogOpen}
        onClose={() => {
          setRenameDialogOpen(false);
          setMenuBatch(null);
        }}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Rename Batch</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            label="Batch Name"
            fullWidth
            value={renameName}
            onChange={(e) => setRenameName(e.target.value)}
            sx={{ mt: 1 }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleRenameConfirm();
            }}
          />
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => {
              setRenameDialogOpen(false);
              setMenuBatch(null);
            }}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            disabled={!renameName.trim() || isRenaming}
            onClick={handleRenameConfirm}
          >
            {isRenaming ? 'Renaming...' : 'Rename'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Delete confirmation */}
      <ConfirmDialog
        open={deleteDialogOpen}
        title="Delete Batch"
        message={`Delete "${menuBatch?.name}"? The images in this batch will not be deleted from your library.`}
        confirmLabel="Delete"
        confirmColor="error"
        onConfirm={handleDeleteConfirm}
        onCancel={() => {
          setDeleteDialogOpen(false);
          setMenuBatch(null);
        }}
      />
    </Box>
  );
}
