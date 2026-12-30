// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Box, Slider, Tooltip, ToggleButtonGroup, ToggleButton } from '@mui/material';
import GridViewIcon from '@mui/icons-material/GridView';
import ViewListIcon from '@mui/icons-material/ViewList';
import AppsIcon from '@mui/icons-material/Apps';
import { useAppStore, type ViewMode } from '@/store/app';

export default function ViewToggle() {
  const { batchViewMode, setBatchViewMode, iconSize, setIconSize } = useAppStore();

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
      <ToggleButtonGroup
        value={batchViewMode}
        exclusive
        onChange={(_e, value: ViewMode | null) => {
          if (value) setBatchViewMode(value);
        }}
        size="small"
        aria-label="View mode"
      >
        <ToggleButton value="grid" aria-label="Grid view">
          <Tooltip title="Grid view">
            <GridViewIcon fontSize="small" />
          </Tooltip>
        </ToggleButton>
        <ToggleButton value="list" aria-label="List view">
          <Tooltip title="List view">
            <ViewListIcon fontSize="small" />
          </Tooltip>
        </ToggleButton>
        <ToggleButton value="icon" aria-label="Icon view">
          <Tooltip title="Adjustable icon view">
            <AppsIcon fontSize="small" />
          </Tooltip>
        </ToggleButton>
      </ToggleButtonGroup>

      {batchViewMode === 'icon' && (
        <Slider
          value={iconSize}
          onChange={(_e, value) => setIconSize(value as number)}
          min={96}
          max={400}
          step={16}
          sx={{ width: 120 }}
          aria-label="Icon size"
          size="small"
        />
      )}
    </Box>
  );
}
