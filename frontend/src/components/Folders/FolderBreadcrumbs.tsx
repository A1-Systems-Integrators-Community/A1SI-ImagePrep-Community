// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Breadcrumbs, Link, Typography } from '@mui/material';
import type { Folder } from '@/types';

interface FolderBreadcrumbsProps {
  breadcrumb: Folder[];
  currentFolderId: string | null;
  onNavigate: (folderId: string | null) => void;
}

export default function FolderBreadcrumbs({
  breadcrumb,
  currentFolderId,
  onNavigate,
}: FolderBreadcrumbsProps) {
  return (
    <Breadcrumbs sx={{ mb: 2 }}>
      {currentFolderId ? (
        <Link
          component="button"
          variant="body2"
          underline="hover"
          color="inherit"
          onClick={() => onNavigate(null)}
        >
          Images
        </Link>
      ) : (
        <Typography variant="body2" sx={{ color: 'text.primary' }}>
          Images
        </Typography>
      )}
      {breadcrumb.map((folder, index) => {
        const isLast = index === breadcrumb.length - 1;
        return isLast ? (
          <Typography key={folder.id} variant="body2" sx={{ color: 'text.primary' }}>
            {folder.name}
          </Typography>
        ) : (
          <Link
            key={folder.id}
            component="button"
            variant="body2"
            underline="hover"
            color="inherit"
            onClick={() => onNavigate(folder.id)}
          >
            {folder.name}
          </Link>
        );
      })}
    </Breadcrumbs>
  );
}
