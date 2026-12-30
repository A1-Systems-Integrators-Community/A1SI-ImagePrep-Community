// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Box,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
  Tooltip,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import CollectionsIcon from '@mui/icons-material/CollectionsOutlined';
import * as api from '@/api/endpoints';
import { useAuthStore } from '@/store/auth';
import { useBatchesStore } from '@/store/batches';
import type { Batch } from '@/types';
import { SidebarHeading } from './SidebarHeading';

/** How many batches the sidebar lists: the newest; the rest are on the Batches page. */
export const SIDEBAR_BATCHES = 12;

/** The newest batches, each a link to its page. */
export default function SidebarBatches() {
  const navigate = useNavigate();
  const location = useLocation();
  const orgId = useAuthStore((s) => s.orgId);
  // The Batches page's own list changes when one is made, renamed or deleted: ask again.
  const pageBatches = useBatchesStore((s) => s.items);
  const [batches, setBatches] = useState<Batch[]>([]);

  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    api
      .listBatches()
      .then(({ data }) => {
        if (!cancelled) setBatches(data.results.slice(0, SIDEBAR_BATCHES));
      })
      .catch(() => {
        // A shortcut: the page shows the failure when it has one.
      });
    return () => {
      cancelled = true;
    };
  }, [orgId, pageBatches]);

  const openId = location.pathname.match(/^\/batches\/([^/]+)/)?.[1] ?? null;
  return (
    <Box component="section" aria-label="Batches">
      <SidebarHeading
        label="Batches"
        action={
          <Tooltip title="Add a batch">
            <IconButton
              size="small"
              aria-label="Add a batch"
              onClick={() => navigate('/batches', { state: { create: 'batch' } })}
            >
              <AddIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        }
      />
      <List dense disablePadding>
        {batches.map((batch) => {
          const active = openId === batch.id;
          return (
            <ListItem key={batch.id} disablePadding>
              <ListItemButton
                selected={active}
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate(`/batches/${batch.id}`)}
                sx={{ mx: 1, my: 0.125, minHeight: 30, pl: 1, pr: 1, gap: 0.75 }}
              >
                <CollectionsIcon fontSize="small" sx={{ color: 'text.secondary' }} />
                <ListItemText
                  primary={batch.name}
                  slotProps={{ primary: { noWrap: true, variant: 'body2', title: batch.name } }}
                />
              </ListItemButton>
            </ListItem>
          );
        })}
      </List>
    </Box>
  );
}
