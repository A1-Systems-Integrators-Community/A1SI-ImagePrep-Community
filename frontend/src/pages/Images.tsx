// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useMemo, useState, useCallback } from 'react';
import {
  Box,
  Button,
  Card,
  CircularProgress,
  IconButton,
  Tooltip,
  Typography,
} from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import CreateNewFolderIcon from '@mui/icons-material/CreateNewFolder';
import DeleteIcon from '@mui/icons-material/Delete';
import DeselectIcon from '@mui/icons-material/Deselect';
import InfoIcon from '@mui/icons-material/InfoOutlined';
import SelectAllIcon from '@mui/icons-material/SelectAll';
import PageHeader from '@/components/common/PageHeader';
import SelectionBar from '@/components/common/SelectionBar';
import AttributePanel, { PANEL_WIDTH } from '@/components/ImageViewer/AttributePanel';
import ImageGrid from '@/components/ImageGrid/ImageGrid';
import ViewToggle from '@/components/ImageGrid/ViewToggle';
import ImageListError from '@/components/ImageGrid/ImageListError';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import FolderCard from '@/components/Folders/FolderCard';
import FolderBreadcrumbs from '@/components/Folders/FolderBreadcrumbs';
import FolderContextMenu from '@/components/Folders/FolderContextMenu';
import { useCreateRequest } from '@/hooks/useCreateRequest';
import { pageModule } from '@/modules';
import NewFolderDialog from '@/components/Folders/NewFolderDialog';
import RenameDialog from '@/components/ImageGrid/RenameDialog';
import FilterBar, { type FilterValues } from '@/components/ImageGrid/FilterBar';
import ImportImagesButton from '@/components/Library/ImportImagesButton';
import DropSheet from '@/components/Library/DropSheet';
import DragDropProvider from '@/components/DragDrop/DragDropProvider';
import DroppableFolder from '@/components/DragDrop/DroppableFolder';
import { useImagesStore, shownSelection } from '@/store/images';
import { useFoldersStore } from '@/store/folders';
import { useAuthStore } from '@/store/auth';
import { useAppStore } from '@/store/app';
import { useNotificationsStore } from '@/store/notifications';
import {
  HEADER_HEIGHT_VAR,
  STATUSBAR_HEIGHT,
  TITLEBAR_HEIGHT,
  belowHeader,
} from '@/utils/windowFrame';
import * as api from '@/api/endpoints';
import { apiErrorDetail } from '@/utils/apiError';
import type { Tag } from '@/types';
import { filtersToListParams, hasActiveFilters } from '@/utils/imageFilters';

export default function Images() {
  const orgId = useAuthStore((s) => s.orgId);
  const batchViewMode = useAppStore((s) => s.batchViewMode);
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const toggleInspector = useAppStore((s) => s.toggleInspector);
  const {
    items,
    isLoading,
    error: listError,
    total,
    hasNext,
    selectedIds,
    selectAll,
    clearSelection,
    deselect,
    fetchImages,
    refetchImages,
    replaceImage,
  } = useImagesStore();
  // The selection is global: act on, and count, only the selected images this page shows.
  const shownSelectedIds = useMemo(() => shownSelection(items, selectedIds), [items, selectedIds]);
  const {
    items: folders,
    currentFolderId,
    breadcrumb,
    isLoading: foldersLoading,
    selectedFolderIds,
    navigateToFolder,
    createFolder,
    renameFolder,
    deleteFolder: deleteFolderAction,
    toggleFolderSelection,
    selectAllFolders,
    clearFolderSelection,
  } = useFoldersStore();
  const addToast = useNotificationsStore((s) => s.addToast);
  const { deleteNote = '' } = pageModule;

  const [availableTags, setAvailableTags] = useState<Tag[]>([]);
  const [isSearchActive, setIsSearchActive] = useState(false);
  // Another folder (the breadcrumb, the sidebar) starts the search over: the filter bar is keyed to it.
  const [filteredIn, setFilteredIn] = useState(currentFolderId);
  if (filteredIn !== currentFolderId) {
    setFilteredIn(currentFolderId);
    setIsSearchActive(false);
  }
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderAsked, answerNewFolder] = useCreateRequest('folder');
  const closeNewFolder = useCallback(() => {
    setNewFolderOpen(false);
    answerNewFolder();
  }, [answerNewFolder]);

  // Folder context menu state
  const [folderMenuAnchor, setFolderMenuAnchor] = useState<HTMLElement | null>(null);
  const [folderMenuId, setFolderMenuId] = useState<string | null>(null);
  const [folderRenameOpen, setFolderRenameOpen] = useState(false);
  const [folderRenameTarget, setFolderRenameTarget] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [folderDeleteOpen, setFolderDeleteOpen] = useState(false);
  const [folderDeleteId, setFolderDeleteId] = useState<string | null>(null);
  const [folderBulkDeleteOpen, setFolderBulkDeleteOpen] = useState(false);

  const anyFolderSelected = selectedFolderIds.size > 0;
  const anyImageSelected = shownSelectedIds.length > 0;
  // The inspector shows the one image that is selected, and nothing for none or for several
  const inspected =
    shownSelectedIds.length === 1
      ? (items.find((i) => i.id === shownSelectedIds[0]) ?? null)
      : null;
  const dataLoading = foldersLoading || (isLoading && items.length === 0);
  const hasContent = folders.length > 0 || items.length > 0;

  // Fetch folders and images for current folder
  useEffect(() => {
    if (orgId) {
      navigateToFolder(currentFolderId);
      fetchImages({ folder: currentFolderId ?? 'root' });
    }
  }, [orgId, currentFolderId, navigateToFolder, fetchImages]);

  // Fetch available tags
  useEffect(() => {
    if (orgId) {
      api
        .listTags()
        .then(({ data }) => setAvailableTags(data))
        .catch(() => {});
    }
  }, [orgId]);

  const handleFilterChange = useCallback(
    (filters: FilterValues) => {
      const filtering = hasActiveFilters(filters);
      setIsSearchActive(filtering);
      // Filters search the whole library; without them the grid shows the current folder.
      if (filtering) {
        fetchImages(filtersToListParams(filters));
      } else {
        fetchImages({ folder: currentFolderId ?? 'root' });
      }
    },
    [currentFolderId, fetchImages],
  );

  const handleNavigateToFolder = useCallback(
    (folderId: string | null) => {
      clearSelection();
      clearFolderSelection();
      navigateToFolder(folderId);
      fetchImages({ folder: folderId ?? 'root' });
    },
    [clearSelection, clearFolderSelection, navigateToFolder, fetchImages],
  );

  const handleDeleteSelected = useCallback(async () => {
    const ids = shownSelectedIds;
    if (ids.length === 0) return;
    try {
      const { data } = await api.bulkDelete(ids);
      deselect(ids);
      refetchImages();
      addToast({
        message: `Deleted ${data?.deleted_count ?? ids.length} image(s)`,
        severity: 'success',
      });
    } catch (err) {
      // The API's reason when it has one (over 500 images, for one).
      const reason = apiErrorDetail(err);
      addToast({
        message: reason ? `Failed to delete images: ${reason}` : 'Failed to delete images',
        severity: 'error',
      });
    }
    setShowDeleteDialog(false);
  }, [shownSelectedIds, deselect, refetchImages, addToast]);

  const handleCreateFolder = useCallback(
    async (name: string) => {
      try {
        await createFolder(name);
        addToast({ message: `Folder "${name}" created`, severity: 'success' });
      } catch {
        addToast({ message: 'Failed to create folder', severity: 'error' });
      }
      closeNewFolder();
    },
    [createFolder, addToast, closeNewFolder],
  );

  const handleFolderContextMenu = useCallback((id: string, anchorEl: HTMLElement) => {
    setFolderMenuAnchor(anchorEl);
    setFolderMenuId(id);
  }, []);

  const handleFolderRename = useCallback(
    (id: string) => {
      const folder = folders.find((f) => f.id === id);
      if (folder) {
        setFolderRenameTarget({ id, name: folder.name });
        setFolderRenameOpen(true);
      }
    },
    [folders],
  );

  const handleFolderRenameConfirm = useCallback(
    async (newName: string) => {
      if (!folderRenameTarget) return;
      try {
        await renameFolder(folderRenameTarget.id, newName);
        addToast({ message: 'Folder renamed', severity: 'success' });
      } catch {
        addToast({ message: 'Failed to rename folder', severity: 'error' });
      }
      setFolderRenameOpen(false);
      setFolderRenameTarget(null);
    },
    [folderRenameTarget, renameFolder, addToast],
  );

  const handleFolderDelete = useCallback((id: string) => {
    setFolderDeleteId(id);
    setFolderDeleteOpen(true);
  }, []);

  const handleFolderDuplicate = useCallback(
    async (id: string) => {
      try {
        await api.duplicateFolder(id);
        navigateToFolder(currentFolderId); // Refresh
        addToast({ message: 'Folder duplicated', severity: 'success' });
      } catch {
        addToast({ message: 'Failed to duplicate folder', severity: 'error' });
      }
    },
    [currentFolderId, navigateToFolder, addToast],
  );

  const handleMoveImages = useCallback(
    async (imageIds: string[], targetFolderId: string) => {
      try {
        await api.bulkMoveImages(imageIds, targetFolderId);
        refetchImages();
        navigateToFolder(currentFolderId); // Refresh folder counts
        addToast({ message: `Moved ${imageIds.length} image(s)`, severity: 'success' });
      } catch {
        addToast({ message: 'Failed to move images', severity: 'error' });
      }
    },
    [currentFolderId, refetchImages, navigateToFolder, addToast],
  );

  const handleFolderDeleteConfirm = useCallback(async () => {
    if (!folderDeleteId) return;
    try {
      await deleteFolderAction(folderDeleteId);
      addToast({ message: 'Folder deleted', severity: 'success' });
    } catch {
      addToast({ message: 'Failed to delete folder', severity: 'error' });
    }
    setFolderDeleteOpen(false);
    setFolderDeleteId(null);
  }, [folderDeleteId, deleteFolderAction, addToast]);

  const handleBulkFolderDelete = useCallback(async () => {
    const ids = Array.from(selectedFolderIds);
    let deletedCount = 0;
    for (const id of ids) {
      try {
        await deleteFolderAction(id);
        deletedCount++;
      } catch {
        // continue
      }
    }
    clearFolderSelection();
    addToast({ message: `Deleted ${deletedCount} folder(s)`, severity: 'success' });
    setFolderBulkDeleteOpen(false);
  }, [selectedFolderIds, deleteFolderAction, clearFolderSelection, addToast]);

  const handleBulkFolderDuplicate = useCallback(async () => {
    const ids = Array.from(selectedFolderIds);
    try {
      await api.bulkCopyFolders(ids, currentFolderId);
      navigateToFolder(currentFolderId);
      clearFolderSelection();
      addToast({ message: `Duplicated ${ids.length} folder(s)`, severity: 'success' });
    } catch {
      addToast({ message: 'Failed to duplicate folders', severity: 'error' });
    }
  }, [selectedFolderIds, currentFolderId, navigateToFolder, clearFolderSelection, addToast]);

  return (
    <Box>
      <PageHeader
        title="Images"
        subtitle={
          listError && items.length === 0
            ? undefined
            : `${total ?? items.length} images${currentFolderId ? '' : ' in your library'}`
        }
        actions={
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            {/* Search and the filters panel; a folder change starts them over */}
            <FilterBar
              key={currentFolderId ?? 'root'}
              availableTags={availableTags}
              onFilterChange={handleFilterChange}
            />
            <Tooltip title="New Folder">
              <IconButton
                size="small"
                aria-label="New Folder"
                onClick={() => setNewFolderOpen(true)}
              >
                <CreateNewFolderIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <ImportImagesButton folderId={currentFolderId} />

            {/* Selecting: everything in the list, or (with none selected) every folder */}
            {!anyFolderSelected && items.length > 0 && shownSelectedIds.length < items.length && (
              <Tooltip title={`${hasNext ? 'Select Loaded' : 'Select All'} (${items.length})`}>
                <IconButton
                  size="small"
                  aria-label={`${hasNext ? 'Select Loaded' : 'Select All'} (${items.length})`}
                  onClick={selectAll}
                >
                  <SelectAllIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
            {!anyFolderSelected && !anyImageSelected && folders.length > 0 && (
              <Tooltip title={`Select Folders (${folders.length})`}>
                <IconButton
                  size="small"
                  aria-label={`Select Folders (${folders.length})`}
                  onClick={selectAllFolders}
                >
                  <SelectAllIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}

            <Tooltip title={inspectorOpen ? 'Hide details' : 'Show details'}>
              <IconButton
                size="small"
                onClick={toggleInspector}
                aria-label="Toggle details panel"
                aria-pressed={inspectorOpen}
                color={inspectorOpen ? 'primary' : 'default'}
              >
                <InfoIcon fontSize="small" />
              </IconButton>
            </Tooltip>

            <ViewToggle />
          </Box>
        }
      />

      {/* The list, and beside it the details of the one image selected. The row runs to the page's edges, under
          the toolbar: the panel is as tall as the window and stays put while the list scrolls. */}
      <Box sx={{ display: 'flex', alignItems: 'flex-start', mt: -3, mb: -3, mx: -3 }}>
        <Box sx={{ flex: 1, minWidth: 0, p: 3 }}>
          {/* Files dragged over the window raise it; until then it draws nothing */}
          <DropSheet
            folderId={currentFolderId}
            destination={breadcrumb.length > 0 ? breadcrumb[breadcrumb.length - 1].name : undefined}
          />

          {/* Breadcrumb navigation (hidden during search) */}
          {!isSearchActive && (
            <FolderBreadcrumbs
              breadcrumb={breadcrumb}
              currentFolderId={currentFolderId}
              onNavigate={handleNavigateToFolder}
            />
          )}

          {/* A failed list request (a 5xx, no answer) says so, rather than passing for an empty library */}
          {!dataLoading && <ImageListError kind="list" onRetry={() => void refetchImages()} />}

          {/* Loading state — wait for both folders and images */}
          {dataLoading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
              <CircularProgress />
            </Box>
          ) : isSearchActive && items.length === 0 ? (
            !listError &&
            !isLoading && (
              <Box sx={{ textAlign: 'center', py: 8 }}>
                <Typography variant="h6" sx={{ color: 'text.secondary', mb: 1 }}>
                  No images match these filters
                </Typography>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  Change the search or the filters, or clear them.
                </Typography>
              </Box>
            )
          ) : !hasContent ? (
            !listError && (
              <Box sx={{ textAlign: 'center', py: 8 }}>
                <Typography variant="h6" sx={{ color: 'text.secondary', mb: 1 }}>
                  {currentFolderId ? 'This folder is empty' : 'No images yet'}
                </Typography>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  Drag images or folders into the window, or use Import images…. They will appear
                  here.
                </Typography>
              </Box>
            )
          ) : (
            <DragDropProvider onMoveImages={handleMoveImages}>
              {/* Folders display — respects view mode, hidden during search */}
              {!isSearchActive &&
                folders.length > 0 &&
                (batchViewMode === 'list' ? (
                  <Card sx={{ mb: 2 }}>
                    {folders.map((folder) => (
                      <DroppableFolder key={folder.id} folderId={folder.id}>
                        <FolderCard
                          folder={folder}
                          variant="list"
                          onClick={handleNavigateToFolder}
                          onContextMenu={handleFolderContextMenu}
                          selected={selectedFolderIds.has(folder.id)}
                          showCheckbox={anyFolderSelected || folders.length > 0}
                          onToggleSelect={toggleFolderSelection}
                        />
                      </DroppableFolder>
                    ))}
                  </Card>
                ) : (
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, mb: 2 }}>
                    {folders.map((folder) => (
                      <DroppableFolder key={folder.id} folderId={folder.id}>
                        <FolderCard
                          folder={folder}
                          onClick={handleNavigateToFolder}
                          onContextMenu={handleFolderContextMenu}
                          selected={selectedFolderIds.has(folder.id)}
                          showCheckbox={anyFolderSelected || folders.length > 0}
                          onToggleSelect={toggleFolderSelection}
                        />
                      </DroppableFolder>
                    ))}
                  </Box>
                ))}

              {/* Images grid */}
              {items.length > 0 && <ImageGrid draggable />}

              {/* A failed next page says so below the grid, where its scrolling stopped */}
              <ImageListError kind="more" />
            </DragDropProvider>
          )}

          {/* What can be done with the selection: at the foot of the content, so showing it moves nothing above */}
          {anyFolderSelected && (
            <SelectionBar label={`${selectedFolderIds.size} folder(s) selected`}>
              <Button
                variant="outlined"
                size="small"
                startIcon={<DeselectIcon />}
                onClick={clearFolderSelection}
              >
                Deselect Folders ({selectedFolderIds.size})
              </Button>
              <Button
                variant="outlined"
                size="small"
                startIcon={<ContentCopyIcon />}
                onClick={handleBulkFolderDuplicate}
              >
                Duplicate
              </Button>
              <Button
                variant="outlined"
                color="error"
                size="small"
                startIcon={<DeleteIcon />}
                onClick={() => setFolderBulkDeleteOpen(true)}
              >
                Delete {selectedFolderIds.size} folder(s)
              </Button>
            </SelectionBar>
          )}
          {!anyFolderSelected && anyImageSelected && (
            <SelectionBar label={`${shownSelectedIds.length} selected`}>
              <Button
                variant="outlined"
                size="small"
                startIcon={<DeselectIcon />}
                onClick={clearSelection}
              >
                Deselect All
              </Button>
              <Button
                variant="outlined"
                color="error"
                size="small"
                startIcon={<DeleteIcon />}
                onClick={() => setShowDeleteDialog(true)}
              >
                Delete {shownSelectedIds.length} selected
              </Button>
            </SelectionBar>
          )}
        </Box>
        <Box
          sx={{
            position: 'sticky',
            top: `var(${HEADER_HEIGHT_VAR}, ${TITLEBAR_HEIGHT}px)`,
            alignSelf: 'flex-start',
            display: 'flex',
            height: belowHeader(STATUSBAR_HEIGHT),
            '& .MuiDrawer-docked, & .MuiDrawer-paper': { height: '100%' },
          }}
        >
          <AttributePanel
            key={inspected?.id}
            image={inspected}
            open={inspectorOpen && inspected !== null}
            onClose={toggleInspector}
            availableTags={availableTags}
            onImageUpdate={replaceImage}
            belowToolbar
          />
          {/* Open with nothing (or several) to show: the same width, so a selection never moves the list under a
              double click */}
          {inspectorOpen && inspected === null && (
            <Box
              component="aside"
              aria-label="Details"
              sx={{
                width: PANEL_WIDTH,
                boxSizing: 'border-box',
                borderLeft: 1,
                borderColor: 'divider',
                p: 2,
                color: 'text.secondary',
              }}
            >
              <Typography variant="body2">
                {shownSelectedIds.length > 1
                  ? `${shownSelectedIds.length} images selected. Select one to see its details.`
                  : 'Select an image to see its details.'}
              </Typography>
            </Box>
          )}
        </Box>
      </Box>

      {/* Dialogs */}
      <ConfirmDialog
        open={showDeleteDialog}
        title="Delete Images"
        message={`Delete ${shownSelectedIds.length} selected image(s)? They move to Recently deleted, where you can restore them for 30 days.${deleteNote}`}
        confirmLabel="Delete"
        confirmColor="error"
        onConfirm={handleDeleteSelected}
        onCancel={() => setShowDeleteDialog(false)}
      />

      <ConfirmDialog
        open={folderBulkDeleteOpen}
        title="Delete Folders"
        message={`Delete ${selectedFolderIds.size} selected folder(s)? Images will be moved to the root level.`}
        confirmLabel="Delete"
        confirmColor="error"
        onConfirm={handleBulkFolderDelete}
        onCancel={() => setFolderBulkDeleteOpen(false)}
      />

      <NewFolderDialog
        open={newFolderOpen || newFolderAsked}
        onConfirm={handleCreateFolder}
        onCancel={closeNewFolder}
      />

      <FolderContextMenu
        anchorEl={folderMenuAnchor}
        folderId={folderMenuId}
        onClose={() => {
          setFolderMenuAnchor(null);
          setFolderMenuId(null);
        }}
        onRename={handleFolderRename}
        onDuplicate={handleFolderDuplicate}
        onDelete={handleFolderDelete}
      />

      <RenameDialog
        open={folderRenameOpen}
        title="Rename Folder"
        fieldLabel="Folder name"
        currentName={folderRenameTarget?.name ?? ''}
        onConfirm={handleFolderRenameConfirm}
        onCancel={() => {
          setFolderRenameOpen(false);
          setFolderRenameTarget(null);
        }}
      />

      <ConfirmDialog
        open={folderDeleteOpen}
        title="Delete Folder"
        message="Delete this folder and all its contents? Images will be moved to the root level."
        confirmLabel="Delete"
        confirmColor="error"
        onConfirm={handleFolderDeleteConfirm}
        onCancel={() => {
          setFolderDeleteOpen(false);
          setFolderDeleteId(null);
        }}
      />
    </Box>
  );
}
