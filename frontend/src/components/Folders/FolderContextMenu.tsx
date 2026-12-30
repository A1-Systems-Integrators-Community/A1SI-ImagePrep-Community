// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { ListItemIcon, ListItemText, Menu, MenuItem } from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteIcon from '@mui/icons-material/Delete';
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove';
import EditIcon from '@mui/icons-material/Edit';
import FileCopyIcon from '@mui/icons-material/FileCopy';

interface FolderContextMenuProps {
  anchorEl: HTMLElement | null;
  folderId: string | null;
  onClose: () => void;
  onRename: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onMoveTo?: (id: string) => void;
  onCopyTo?: (id: string) => void;
  onDelete: (id: string) => void;
}

export default function FolderContextMenu({
  anchorEl,
  folderId,
  onClose,
  onRename,
  onDuplicate,
  onMoveTo,
  onCopyTo,
  onDelete,
}: FolderContextMenuProps) {
  if (!folderId) return null;

  return (
    <Menu
      anchorEl={anchorEl}
      open={Boolean(anchorEl)}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
    >
      <MenuItem
        onClick={() => {
          onRename(folderId);
          onClose();
        }}
      >
        <ListItemIcon>
          <EditIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>Rename</ListItemText>
      </MenuItem>
      {onDuplicate && (
        <MenuItem
          onClick={() => {
            onDuplicate(folderId);
            onClose();
          }}
        >
          <ListItemIcon>
            <ContentCopyIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Duplicate</ListItemText>
        </MenuItem>
      )}
      {onCopyTo && (
        <MenuItem
          onClick={() => {
            onCopyTo(folderId);
            onClose();
          }}
        >
          <ListItemIcon>
            <FileCopyIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Copy to Folder</ListItemText>
        </MenuItem>
      )}
      {onMoveTo && (
        <MenuItem
          onClick={() => {
            onMoveTo(folderId);
            onClose();
          }}
        >
          <ListItemIcon>
            <DriveFileMoveIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>Move to Folder</ListItemText>
        </MenuItem>
      )}
      <MenuItem
        onClick={() => {
          onDelete(folderId);
          onClose();
        }}
        sx={{ color: 'error.main' }}
      >
        <ListItemIcon sx={{ color: 'error.main' }}>
          <DeleteIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>Delete</ListItemText>
      </MenuItem>
    </Menu>
  );
}
