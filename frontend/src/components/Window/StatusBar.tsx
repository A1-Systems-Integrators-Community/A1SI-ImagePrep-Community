// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { pageModule, useModuleScene } from '@/modules';
import { useBatchesStore } from '@/store/batches';
import { useFoldersStore } from '@/store/folders';
import { shownSelection, useImagesStore } from '@/store/images';
import { STATUSBAR_HEIGHT } from '@/utils/windowFrame';

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** What the current screen is showing, in a few words, from the stores it fills. */
function useScene(pathname: string): readonly string[] {
  const images = useImagesStore((s) => s.items);
  const imageTotal = useImagesStore((s) => s.total);
  const imageError = useImagesStore((s) => s.error);
  const filtering = useImagesStore((s) =>
    Object.keys(s.listParams).some((key) => key !== 'folder'),
  );
  const selectedIds = useImagesStore((s) => s.selectedIds);
  const breadcrumb = useFoldersStore((s) => s.breadcrumb);
  const batchTotal = useBatchesStore((s) => s.total);
  const batchCount = useBatchesStore((s) => s.items.length);
  const added = useModuleScene(pathname);
  const selected = useMemo(() => shownSelection(images, selectedIds).length, [images, selectedIds]);

  if (pathname === '/images') {
    // Nothing is counted until a list has arrived, or after one failed: never "0 images" for "don't know"
    if (imageError || (imageTotal === null && images.length === 0)) return [];
    // A search runs over the whole library, whatever folder is open
    const place =
      filtering || breadcrumb.length === 0 ? 'Library' : breadcrumb.map((f) => f.name).join(' / ');
    const count = plural(imageTotal ?? images.length, filtering ? 'matching image' : 'image');
    const parts = [place, count];
    if (selected > 0) parts.push(`${selected.toLocaleString()} selected`);
    return parts;
  }
  if (pathname === '/batches') {
    return batchTotal === null && batchCount === 0
      ? []
      : [plural(batchTotal ?? batchCount, 'batch', 'batches')];
  }
  return added;
}

/**
 * The foot of the window: where you are and what is selected. A strip of text, not a second toolbar: nothing here is
 * needed to use the app.
 */
export default function StatusBar({ pathname }: { pathname: string }) {
  const scene = useScene(pathname);
  const { StatusItem } = pageModule;

  return (
    <Box
      component="footer"
      sx={{
        position: 'sticky',
        bottom: 0,
        zIndex: (t) => t.zIndex.appBar,
        flexShrink: 0,
        height: STATUSBAR_HEIGHT,
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        px: 2,
        bgcolor: 'background.default',
        borderTop: 1,
        borderColor: 'divider',
        color: 'text.secondary',
      }}
    >
      <Typography
        variant="caption"
        noWrap
        data-testid="status-scene"
        title={scene.join(' · ')}
        sx={{ minWidth: 0, flexGrow: 1 }}
      >
        {scene.join(' · ')}
      </Typography>
      {StatusItem && <StatusItem />}
    </Box>
  );
}
