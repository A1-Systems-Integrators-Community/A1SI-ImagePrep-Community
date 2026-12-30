// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useNavigate } from 'react-router-dom';
import { Box, IconButton, Tooltip, Typography } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { useEffect, useRef, type ReactNode } from 'react';
import { pageModule } from '@/modules';
import { HEADER_HEIGHT_VAR, TITLEBAR_HEIGHT, clearOfWindowButtons } from '@/utils/windowFrame';

interface PageHeaderProps {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  backTo?: { label: string; path: string };
}

/**
 * The page's toolbar, which in the desktop app is the window's title bar: the title and count, then
 * the page's actions. It stays at the top while the page scrolls, and runs the width of the content.
 */
export default function PageHeader({ title, subtitle, actions, backTo }: PageHeaderProps) {
  const navigate = useNavigate();
  const { Banner } = pageModule;
  const ref = useRef<HTMLElement>(null);

  // The toolbar wraps in a narrow window: publish its height for what is pinned under it
  useEffect(() => {
    const header = ref.current;
    if (!header || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty(HEADER_HEIGHT_VAR, `${header.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(header);
    return () => {
      observer.disconnect();
      root.style.removeProperty(HEADER_HEIGHT_VAR);
    };
  }, []);

  return (
    <Box
      ref={ref}
      component="header"
      sx={{
        position: 'sticky',
        top: 0,
        zIndex: (t) => t.zIndex.appBar,
        // Out of the main area's padding, to its edges.
        mx: -3,
        mt: -3,
        mb: 3,
        bgcolor: 'background.default',
        borderBottom: 1,
        borderColor: 'divider',
        WebkitAppRegion: 'drag',
      }}
    >
      {/* The title bar row: its height doesn't change with what is under it */}
      <Box
        sx={{
          // With the line under the header, the title bar's height
          minHeight: TITLEBAR_HEIGHT - 1,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          columnGap: 1.5,
          rowGap: 0.5,
          py: 0.5,
          pl: 2,
          pr: clearOfWindowButtons(12),
        }}
      >
        {backTo && (
          <Tooltip title={backTo.label}>
            <IconButton
              onClick={() => navigate(backTo.path)}
              size="small"
              aria-label={backTo.label}
            >
              <ArrowBackIcon />
            </IconButton>
          </Tooltip>
        )}
        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1.5, minWidth: 0, flexGrow: 1 }}>
          {/* Cut at the edge of the bar: the full text is the tooltip */}
          <Typography
            variant="subtitle1"
            component="h1"
            noWrap
            title={title}
            sx={{ fontWeight: 600 }}
          >
            {title}
          </Typography>
          {subtitle && (
            <Typography
              variant="body2"
              noWrap
              title={subtitle}
              sx={{ color: 'text.secondary', minWidth: 0 }}
            >
              {subtitle}
            </Typography>
          )}
        </Box>
        {actions && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
            {actions}
          </Box>
        )}
      </Box>
      {/* Inside the toolbar, so its height counts in what is pinned under it */}
      {Banner && <Banner />}
    </Box>
  );
}
