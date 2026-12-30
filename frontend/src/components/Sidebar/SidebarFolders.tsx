// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Box, IconButton, List, ListItemButton, ListItemText, Tooltip } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import FolderIcon from '@mui/icons-material/FolderOutlined';
import * as api from '@/api/endpoints';
import { useAuthStore } from '@/store/auth';
import { useFoldersStore } from '@/store/folders';
import { useImagesStore } from '@/store/images';
import type { Folder } from '@/types';
import { SidebarHeading } from './SidebarHeading';

/** The folders, as a tree that opens a level at a time. `null` is the library's top. */
export default function SidebarFolders() {
  const navigate = useNavigate();
  const location = useLocation();
  const orgId = useAuthStore((s) => s.orgId);
  const currentFolderId = useFoldersStore((s) => s.currentFolderId);
  // The page's own list changes when a folder is made, renamed or deleted: the tree asks again.
  const pageFolders = useFoldersStore((s) => s.items);
  const navigateToFolder = useFoldersStore((s) => s.navigateToFolder);
  const clearFolderSelection = useFoldersStore((s) => s.clearFolderSelection);
  const clearSelection = useImagesStore((s) => s.clearSelection);

  const [levels, setLevels] = useState<Record<string, Folder[]>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const onImages = location.pathname === '/images';

  /** One level of the tree, or nothing when it can't be had: the tree is a shortcut, and the page shows a failure. */
  const level = useCallback(
    (parent: string) =>
      api
        .listFolders({ parent })
        .then(({ data }): [string, Folder[]] | null => [parent, data])
        .catch(() => null),
    [],
  );

  // The top level, and every level that is open, again whenever the page's own list changes.
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    void Promise.all(['root', ...openRef.current].map(level)).then((answers) => {
      if (cancelled) return;
      setLevels((seen) => {
        const next = { ...seen };
        for (const answer of answers) if (answer) next[answer[0]] = answer[1];
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [orgId, pageFolders, level]);

  const go = useCallback(
    (folderId: string) => {
      clearSelection();
      clearFolderSelection();
      void navigateToFolder(folderId);
      navigate('/images');
    },
    [clearSelection, clearFolderSelection, navigateToFolder, navigate],
  );

  const toggle = useCallback(
    (folder: Folder) => {
      const next = new Set(open);
      if (next.has(folder.id)) next.delete(folder.id);
      else {
        next.add(folder.id);
        void level(folder.id).then((answer) => {
          if (answer) setLevels((seen) => ({ ...seen, [answer[0]]: answer[1] }));
        });
      }
      setOpen(next);
    },
    [open, level],
  );

  const row = (folder: Folder, depth: number): React.ReactNode => {
    const expandable = folder.subfolder_count > 0;
    const expanded = open.has(folder.id);
    const active = onImages && currentFolderId === folder.id;
    return (
      <Box key={folder.id}>
        {/* The arrow and the name are two buttons side by side: one never sits inside the other */}
        <Box sx={{ display: 'flex', alignItems: 'center', mx: 1, my: 0.125, pl: depth * 1.5 }}>
          {expandable ? (
            <IconButton
              size="small"
              aria-label={`${expanded ? 'Collapse' : 'Expand'} ${folder.name}`}
              aria-expanded={expanded}
              onClick={() => toggle(folder)}
              sx={{ p: 0.25 }}
            >
              {expanded ? (
                <ExpandMoreIcon fontSize="small" />
              ) : (
                <ChevronRightIcon fontSize="small" />
              )}
            </IconButton>
          ) : (
            <Box sx={{ width: 24, flexShrink: 0 }} />
          )}
          <ListItemButton
            selected={active}
            aria-current={active ? 'page' : undefined}
            onClick={() => go(folder.id)}
            sx={{ minHeight: 30, px: 0.75, gap: 0.75, minWidth: 0 }}
          >
            <FolderIcon fontSize="small" sx={{ color: 'text.secondary' }} />
            <ListItemText
              primary={folder.name}
              slotProps={{ primary: { noWrap: true, variant: 'body2', title: folder.name } }}
            />
          </ListItemButton>
        </Box>
        {expanded && (levels[folder.id] ?? []).map((child) => row(child, depth + 1))}
      </Box>
    );
  };

  const top = levels.root ?? [];
  return (
    <Box component="section" aria-label="Folders">
      <SidebarHeading
        label="Folders"
        action={
          <Tooltip title="Add a folder">
            <IconButton
              size="small"
              aria-label="Add a folder"
              onClick={() => navigate('/images', { state: { create: 'folder' } })}
            >
              <AddIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        }
      />
      <List dense disablePadding component="div">
        {top.map((folder) => row(folder, 0))}
      </List>
    </Box>
  );
}
