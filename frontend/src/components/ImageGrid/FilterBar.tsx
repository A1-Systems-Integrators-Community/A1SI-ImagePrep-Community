// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Autocomplete,
  Badge,
  Box,
  Button,
  Chip,
  InputAdornment,
  MenuItem,
  Popover,
  Slider,
  TextField,
  Typography,
} from '@mui/material';
import FilterListIcon from '@mui/icons-material/FilterList';
import FilterListOffIcon from '@mui/icons-material/FilterListOff';
import SearchIcon from '@mui/icons-material/Search';
import type { Tag } from '@/types';

export interface FilterValues {
  search: string;
  contentType: string;
  aiScoreRange: [number, number];
  tags: Tag[];
  dateFrom: string;
  dateTo: string;
}

const EMPTY_FILTERS: FilterValues = {
  search: '',
  contentType: '',
  aiScoreRange: [0, 1],
  tags: [],
  dateFrom: '',
  dateTo: '',
};

const CONTENT_TYPES = [
  { value: '', label: 'All types' },
  { value: 'image/jpeg', label: 'JPEG' },
  { value: 'image/png', label: 'PNG' },
  { value: 'image/webp', label: 'WebP' },
  { value: 'image/avif', label: 'AVIF' },
  { value: 'image/tiff', label: 'TIFF' },
];

const DEBOUNCE_MS = 300;

interface FilterBarProps {
  availableTags: Tag[];
  onFilterChange: (filters: FilterValues) => void;
  /** What the search box reads, when it isn't pictures. */
  searchPlaceholder?: string;
  /** The search box's name for assistive technology: what it searches. */
  searchLabel?: string;
}

export default function FilterBar({
  availableTags,
  onFilterChange,
  searchPlaceholder = 'Filename, notes, tags...',
  searchLabel = 'Search images',
}: FilterBarProps) {
  const [filters, setFilters] = useState<FilterValues>(EMPTY_FILTERS);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFilterChangeRef = useRef(onFilterChange);
  useEffect(() => {
    onFilterChangeRef.current = onFilterChange;
  }, [onFilterChange]);

  // Cleanup debounce timer on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const emitChange = useCallback((next: FilterValues) => {
    onFilterChangeRef.current(next);
  }, []);

  const emitDebounced = useCallback(
    (next: FilterValues) => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        emitChange(next);
      }, DEBOUNCE_MS);
    },
    [emitChange],
  );

  const updateFilter = useCallback(
    <K extends keyof FilterValues>(key: K, value: FilterValues[K]) => {
      // Compute next from current `filters` outside the setFilters updater
      // function. Putting the parent-callback side effect INSIDE the updater
      // makes React fire it during reconciliation, which triggers a
      // "Cannot update a component while rendering a different component"
      // warning when the parent's onFilterChange calls setState on Images.
      const next = { ...filters, [key]: value };
      setFilters(next);
      // Debounce text inputs; emit immediately for dropdowns, sliders, tags
      if (key === 'search') {
        emitDebounced(next);
      } else {
        emitChange(next);
      }
    },
    [filters, emitChange, emitDebounced],
  );

  const handleClear = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    setFilters(EMPTY_FILTERS);
    emitChange(EMPTY_FILTERS);
  }, [emitChange]);

  const hasActiveFilters =
    filters.search !== '' ||
    filters.contentType !== '' ||
    filters.aiScoreRange[0] !== 0 ||
    filters.aiScoreRange[1] !== 1 ||
    filters.tags.length > 0 ||
    filters.dateFrom !== '' ||
    filters.dateTo !== '';

  // What the Filters button counts: everything but the search, which is on view in the toolbar.
  const narrowedBy =
    (filters.contentType !== '' ? 1 : 0) +
    (filters.aiScoreRange[0] !== 0 || filters.aiScoreRange[1] !== 1 ? 1 : 0) +
    (filters.tags.length > 0 ? 1 : 0) +
    (filters.dateFrom !== '' || filters.dateTo !== '' ? 1 : 0);

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      {/* Search -- debounced, in the toolbar */}
      <TextField
        placeholder={searchPlaceholder}
        size="small"
        type="search"
        value={filters.search}
        onChange={(e) => updateFilter('search', e.target.value)}
        sx={{ flex: '1 1 150px', minWidth: 150, maxWidth: 240 }}
        slotProps={{
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
          },
          htmlInput: { 'aria-label': searchLabel },
        }}
      />

      {/* The rest of the filters, in a panel under the button */}
      <Badge color="primary" badgeContent={narrowedBy} overlap="rectangular">
        <Button
          variant="outlined"
          size="small"
          startIcon={<FilterListIcon />}
          onClick={(e) => setAnchor(e.currentTarget)}
          aria-haspopup="dialog"
          aria-expanded={anchor !== null}
        >
          Filters
        </Button>
      </Badge>

      {/* Clear filters */}
      {hasActiveFilters && (
        <Button variant="text" startIcon={<FilterListOffIcon />} onClick={handleClear} size="small">
          Clear Filters
        </Button>
      )}

      <Popover
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{
          paper: {
            role: 'dialog',
            'aria-label': 'Filters',
            sx: { p: 2, width: 340, display: 'flex', flexDirection: 'column', gap: 2 },
          },
        }}
      >
        {/* Content type */}
        <TextField
          select
          label="Type"
          size="small"
          value={filters.contentType}
          onChange={(e) => updateFilter('contentType', e.target.value)}
        >
          {CONTENT_TYPES.map((ct) => (
            <MenuItem key={ct.value} value={ct.value}>
              {ct.label}
            </MenuItem>
          ))}
        </TextField>

        {/* AI score range slider */}
        <Box sx={{ px: 1 }}>
          <Typography variant="caption" gutterBottom sx={{ color: 'text.secondary' }}>
            AI Score Range
          </Typography>
          <Slider
            value={filters.aiScoreRange}
            onChange={(_, value) => updateFilter('aiScoreRange', value as [number, number])}
            onChangeCommitted={(_, value) =>
              emitChange({ ...filters, aiScoreRange: value as [number, number] })
            }
            valueLabelDisplay="auto"
            step={0.05}
            min={0}
            max={1}
            valueLabelFormat={(v) => v.toFixed(2)}
            size="small"
            aria-label="AI score range filter"
            getAriaValueText={(v) => `${(v * 100).toFixed(0)}%`}
          />
        </Box>

        {/* Tag multi-select chips */}
        <Autocomplete
          multiple
          size="small"
          options={availableTags}
          getOptionLabel={(option) => option.name}
          isOptionEqualToValue={(option, value) => option.id === value.id}
          value={filters.tags}
          onChange={(_, value) => updateFilter('tags', value)}
          renderValue={(value, getItemProps) =>
            value.map((tag, index) => {
              const { key, ...rest } = getItemProps({ index });
              return (
                <Chip
                  key={key}
                  label={tag.name}
                  size="small"
                  sx={{
                    bgcolor: tag.color || '#6B7280',
                    color: '#fff',
                    '& .MuiChip-deleteIcon': {
                      color: '#fff',
                      opacity: 0.7,
                      '&:hover': { opacity: 1 },
                    },
                  }}
                  {...rest}
                />
              );
            })
          }
          renderInput={(params) => (
            <TextField {...params} label="Tags" placeholder="Filter by tag" />
          )}
        />

        {/* Date range */}
        <Box sx={{ display: 'flex', gap: 1.5 }}>
          <TextField
            label="From"
            type="date"
            size="small"
            value={filters.dateFrom}
            onChange={(e) => updateFilter('dateFrom', e.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
            sx={{ flex: 1 }}
          />
          <TextField
            label="To"
            type="date"
            size="small"
            value={filters.dateTo}
            onChange={(e) => updateFilter('dateTo', e.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
            sx={{ flex: 1 }}
          />
        </Box>
      </Popover>
    </Box>
  );
}
