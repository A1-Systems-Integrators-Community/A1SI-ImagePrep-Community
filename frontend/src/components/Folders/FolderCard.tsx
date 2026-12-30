// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Box, Card, CardActionArea, Checkbox, IconButton, Typography } from '@mui/material';
import FolderIcon from '@mui/icons-material/Folder';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import type { Folder } from '@/types';

interface FolderCardProps {
  folder: Folder;
  onClick: (id: string) => void;
  onContextMenu?: (id: string, anchorEl: HTMLElement) => void;
  selected?: boolean;
  showCheckbox?: boolean;
  onToggleSelect?: (id: string) => void;
  variant?: 'card' | 'list';
}

export default function FolderCard({
  folder,
  onClick,
  onContextMenu,
  selected = false,
  showCheckbox = false,
  onToggleSelect,
  variant = 'card',
}: FolderCardProps) {
  if (variant === 'list') {
    return (
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1.5,
          px: 2,
          py: 1,
          borderBottom: 1,
          borderColor: 'divider',
          bgcolor: selected ? 'action.selected' : 'background.paper',
          cursor: 'pointer',
          '&:hover': {
            bgcolor: selected ? 'action.selected' : 'action.hover',
            '& .folder-card-menu': { opacity: 1 },
          },
        }}
        onClick={() => onClick(folder.id)}
      >
        {showCheckbox && (
          <Checkbox
            size="small"
            checked={selected}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect?.(folder.id);
            }}
            sx={{ p: 0 }}
          />
        )}
        <FolderIcon sx={{ fontSize: 24, color: 'primary.main' }} />
        <Typography variant="body2" noWrap sx={{ fontWeight: 500, flex: 1, minWidth: 0 }}>
          {folder.name}
        </Typography>
        <Typography variant="caption" sx={{ color: 'text.secondary', flexShrink: 0 }}>
          {folder.image_count} image{folder.image_count !== 1 ? 's' : ''}
          {folder.subfolder_count > 0 &&
            `, ${folder.subfolder_count} folder${folder.subfolder_count !== 1 ? 's' : ''}`}
        </Typography>
        {onContextMenu && (
          <IconButton
            className="folder-card-menu"
            size="small"
            onClick={(e) => {
              e.stopPropagation();
              onContextMenu(folder.id, e.currentTarget);
            }}
            sx={{ opacity: 0, transition: 'opacity 0.15s ease' }}
            aria-label={`Actions for folder ${folder.name}`}
          >
            <MoreVertIcon fontSize="small" />
          </IconButton>
        )}
      </Box>
    );
  }

  return (
    <Card
      onContextMenu={
        onContextMenu
          ? (e) => {
              e.preventDefault();
              onContextMenu(folder.id, e.currentTarget as HTMLElement);
            }
          : undefined
      }
      sx={{
        width: 200,
        position: 'relative',
        outline: selected ? 2 : 0,
        outlineColor: 'primary.main',
        '&:hover': {
          boxShadow: 3,
          '& .folder-card-menu': { opacity: 1 },
          '& .folder-card-check': { opacity: 1 },
        },
      }}
    >
      <CardActionArea
        onClick={() => onClick(folder.id)}
        sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, py: 1.5 }}
      >
        <FolderIcon sx={{ fontSize: 40, color: 'primary.main' }} />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="body2" noWrap sx={{ fontWeight: 500 }}>
            {folder.name}
          </Typography>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {folder.image_count} image{folder.image_count !== 1 ? 's' : ''}
            {folder.subfolder_count > 0 &&
              `, ${folder.subfolder_count} folder${folder.subfolder_count !== 1 ? 's' : ''}`}
          </Typography>
        </Box>
      </CardActionArea>
      {showCheckbox && (
        <Checkbox
          className="folder-card-check"
          size="small"
          checked={selected}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect?.(folder.id);
          }}
          sx={{
            position: 'absolute',
            top: 4,
            left: 4,
            opacity: selected ? 1 : 0,
            transition: 'opacity 0.15s ease',
            p: 0,
          }}
        />
      )}
      {onContextMenu && (
        <IconButton
          className="folder-card-menu"
          size="small"
          onClick={(e) => {
            e.stopPropagation();
            onContextMenu(folder.id, e.currentTarget);
          }}
          sx={{
            position: 'absolute',
            top: 4,
            right: 4,
            opacity: 0,
            transition: 'opacity 0.15s ease',
          }}
          aria-label={`Actions for folder ${folder.name}`}
        >
          <MoreVertIcon fontSize="small" />
        </IconButton>
      )}
    </Card>
  );
}
