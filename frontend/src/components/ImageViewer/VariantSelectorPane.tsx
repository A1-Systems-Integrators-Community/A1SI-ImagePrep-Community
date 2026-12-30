// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Box, IconButton, List, ListItemButton, ListItemText, Typography } from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { formatFileSize } from '@/utils/format';
import type { OutputImage } from '@/types';

interface VariantSelectorPaneProps {
  variants: OutputImage[];
  selectedId: string | null;
  onSelect: (variant: OutputImage) => void;
  collapsed: boolean;
  onToggle: () => void;
}

const PANE_WIDTH = 240;
const COLLAPSED_WIDTH = 36;

export default function VariantSelectorPane({
  variants,
  selectedId,
  onSelect,
  collapsed,
  onToggle,
}: VariantSelectorPaneProps) {
  return (
    <Box
      sx={{
        width: collapsed ? COLLAPSED_WIDTH : PANE_WIDTH,
        flexShrink: 0,
        borderRight: 1,
        borderColor: 'divider',
        bgcolor: 'background.paper',
        display: 'flex',
        flexDirection: 'column',
        transition: (t) =>
          t.transitions.create('width', {
            duration: t.transitions.duration.shorter,
          }),
        overflow: 'hidden',
      }}
    >
      {/* Toggle button */}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: collapsed ? 'center' : 'space-between',
          px: collapsed ? 0 : 1.5,
          py: 0.5,
          borderBottom: 1,
          borderColor: 'divider',
          flexShrink: 0,
        }}
      >
        {!collapsed && (
          <Typography variant="caption" sx={{ fontWeight: 600, color: 'text.secondary' }}>
            Variants ({variants.length})
          </Typography>
        )}
        <IconButton
          size="small"
          onClick={onToggle}
          aria-label={collapsed ? 'Expand variants' : 'Collapse variants'}
        >
          {collapsed ? <ChevronRightIcon fontSize="small" /> : <ChevronLeftIcon fontSize="small" />}
        </IconButton>
      </Box>

      {/* Variant list (hidden when collapsed) */}
      {!collapsed && (
        <List dense disablePadding sx={{ flex: 1, overflow: 'auto' }}>
          {variants.map((v) => {
            const isSelected = v.id === selectedId;
            return (
              <ListItemButton
                key={v.id}
                selected={isSelected}
                onClick={() => onSelect(v)}
                sx={{
                  borderLeft: 3,
                  borderColor: isSelected ? 'primary.main' : 'transparent',
                  py: 0.75,
                  '&.Mui-selected': {
                    bgcolor: 'action.selected',
                  },
                }}
              >
                <ListItemText
                  primary={
                    <Typography variant="body2" noWrap sx={{ fontWeight: isSelected ? 600 : 400 }}>
                      {v.preset_label || 'Custom'}
                    </Typography>
                  }
                  secondary={
                    <Typography variant="caption" component="span" sx={{ color: 'text.secondary' }}>
                      {v.width}x{v.height} {(v.format ?? '').toUpperCase()} --{' '}
                      {formatFileSize(v.file_size)}
                    </Typography>
                  }
                />
              </ListItemButton>
            );
          })}
        </List>
      )}
    </Box>
  );
}
