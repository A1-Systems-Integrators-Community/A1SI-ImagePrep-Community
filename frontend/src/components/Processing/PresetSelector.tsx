// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FormControl,
  InputLabel,
  ListItemText,
  ListSubheader,
  MenuItem,
  Select,
  type SelectChangeEvent,
} from '@mui/material';
import { useProcessingStore } from '@/store/processing';
import { useNotificationsStore } from '@/store/notifications';
import { usePresetRows } from '@/modules';
import * as api from '@/api/endpoints';
import type { PlatformPreset, ProcessingPreset, ProcessingPresetSummary } from '@/types';
import { formatTargetSize } from './optionLabels';

const LOSSY_FORMATS: readonly string[] = ['jpeg', 'webp', 'avif'];

/**
 * A catalogue entry's own values, as the seed makes its preset (`presetFields` in
 * `engine/packages/jobs-api/src/platform-presets.ts`: a lossy format meets the upload limit with the size target),
 * for an entry with no `preset_id` yet.
 */
function entryPreset(pp: PlatformPreset): Partial<ProcessingPreset> {
  const sizeTarget = LOSSY_FORMATS.includes(pp.output_format) ? pp.max_file_bytes : null;
  return {
    name: pp.name,
    target_width: pp.width,
    target_height: pp.height,
    resize_mode: pp.resize_mode,
    output_format: pp.output_format,
    quality: pp.quality,
    circle_crop: pp.circle_crop,
    optimize_file_size: sizeTarget !== null,
    optimize_target_bytes: sizeTarget,
  };
}

/** A platform preset's menu label: its name and size, `(400x400)`, or `(1280w)` for a width alone. */
function platformLabel(pp: PlatformPreset): string {
  const size = formatTargetSize(pp.width, pp.height);
  return size ? `${pp.name} (${size})` : pp.name;
}

/**
 * Dropdown for selecting a processing preset.
 * Groups presets by category: System, Platform (grouped by category), User, and Custom.
 * Loading a preset populates the OptionSetEditor with its values.
 *
 * A saved preset is fetched in full (GET /presets/{id}/) on selection, since the list endpoint
 * returns only summary fields. A platform preset is the system preset seeded from its entry,
 * fetched by its `preset_id`: its size (a width alone for a responsive breakpoint), resize mode,
 * format, quality, size target and circle crop fill the options, and a job is sent by that id while
 * they stay as loaded (`jobPreset` in the store). A fetch applies only while no other load or edit
 * came since the pick.
 */
export default function PresetSelector() {
  const [selectedValue, setSelectedValue] = useState('');
  const { presets, platformPresets, loadPreset, resetOptions, fetchPresets, fetchPlatformPresets } =
    useProcessingStore();
  const addToast = useNotificationsStore((s) => s.addToast);
  const rowOf = usePresetRows();
  // The latest pick: a preset fetched for an earlier one that answers later is not applied
  const latestPick = useRef('');

  useEffect(() => {
    fetchPresets();
    fetchPlatformPresets();
  }, [fetchPresets, fetchPlatformPresets]);

  // Separate presets by type
  const systemPresets = useMemo(() => presets.filter((p) => p.is_system), [presets]);

  const userPresets = useMemo(() => presets.filter((p) => !p.is_system), [presets]);

  // Group platform presets by platform name
  const platformGroups = useMemo(() => {
    const groups = new Map<string, typeof platformPresets>();
    for (const pp of platformPresets) {
      const category = pp.platform || 'Other';
      if (!groups.has(category)) {
        groups.set(category, []);
      }
      groups.get(category)!.push(pp);
    }
    return groups;
  }, [platformPresets]);

  /**
   * Fetch the whole preset and load it, unless another pick came since, or the options changed
   * while it was fetched: an edit, Manage Presets' Load or Reset makes a new options object, and
   * overwriting it with an older pick would undo that.
   */
  const fetchAndLoad = (value: string, id: string, sendById: boolean) => {
    const optionsAtPick = useProcessingStore.getState().currentOptions;
    api.getPreset(id).then(
      ({ data }) => {
        if (latestPick.current !== value) return;
        if (useProcessingStore.getState().currentOptions === optionsAtPick) {
          loadPreset(data, { sendById });
        } else {
          // Not loaded, so the select doesn't name it
          setSelectedValue('');
        }
      },
      () => {
        if (latestPick.current !== value) return;
        setSelectedValue('');
        addToast({ message: 'The preset could not be loaded. Try again.', severity: 'error' });
      },
    );
  };

  const handleChange = (event: SelectChangeEvent<string>) => {
    const value = event.target.value;
    setSelectedValue(value);
    latestPick.current = value;

    if (value === '__custom__') {
      resetOptions();
      return;
    }

    // Check if it's a platform preset (prefixed with "platform:{platform}:")
    if (value.startsWith('platform:')) {
      const key = value.slice('platform:'.length); // "instagram:Instagram Profile"
      const sepIdx = key.indexOf(':');
      const platform = sepIdx >= 0 ? key.slice(0, sepIdx) : '';
      const name = sepIdx >= 0 ? key.slice(sepIdx + 1) : key;
      const pp = platformPresets.find((p) => p.platform === platform && p.name === name);
      if (pp?.preset_id) fetchAndLoad(value, pp.preset_id, true);
      else if (pp) loadPreset(entryPreset(pp));
      return;
    }

    // Regular preset — fetch full detail to get all fields
    const presetSummary = presets.find((p) => p.id === value);
    if (presetSummary) fetchAndLoad(value, presetSummary.id, false);
  };

  const presetItem = (preset: ProcessingPresetSummary) => {
    const { secondary, ...row } = rowOf(preset);
    return (
      <MenuItem key={preset.id} value={preset.id} {...row}>
        {secondary ? (
          <ListItemText
            primary={preset.name}
            secondary={secondary}
            slotProps={{ primary: { variant: 'body1' }, secondary: { variant: 'caption' } }}
            sx={{ my: 0 }}
          />
        ) : (
          preset.name
        )}
      </MenuItem>
    );
  };

  return (
    <FormControl fullWidth size="small">
      <InputLabel id="preset-selector-label">Load Preset</InputLabel>
      <Select
        labelId="preset-selector-label"
        label="Load Preset"
        value={selectedValue}
        onChange={handleChange}
        // Every row can be reached with the arrow keys, so that a screen reader says it, a disabled one too
        MenuProps={{ slotProps: { list: { disabledItemsFocusable: true } } }}
      >
        <MenuItem value="__custom__">
          <em>Custom (start fresh)</em>
        </MenuItem>

        {/* System presets */}
        {systemPresets.length > 0 && [
          <ListSubheader key="system-header">System Presets</ListSubheader>,
          ...systemPresets.map(presetItem),
        ]}

        {/* Platform presets by category */}
        {Array.from(platformGroups.entries()).map(([category, items]) => [
          <ListSubheader key={`platform-${category}`}>
            {category.charAt(0).toUpperCase() + category.slice(1)}
          </ListSubheader>,
          ...items.map((pp) => (
            <MenuItem
              key={`platform:${pp.platform}:${pp.name}`}
              value={`platform:${pp.platform}:${pp.name}`}
            >
              {platformLabel(pp)}
            </MenuItem>
          )),
        ])}

        {/* User presets */}
        {userPresets.length > 0 && [
          <ListSubheader key="user-header">My Presets</ListSubheader>,
          ...userPresets.map(presetItem),
        ]}
      </Select>
    </FormControl>
  );
}
