// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useRef, useState } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import {
  Alert,
  Box,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  Snackbar,
  Tooltip,
} from '@mui/material';
import CollectionsIcon from '@mui/icons-material/Collections';
import DeletedIcon from '@mui/icons-material/RestoreFromTrashOutlined';
import LockIcon from '@mui/icons-material/LockOutlined';
import PhotoLibraryIcon from '@mui/icons-material/PhotoLibrary';
import SettingsIcon from '@mui/icons-material/SettingsOutlined';
import MoreIcon from '@mui/icons-material/MoreHoriz';
import SidebarIcon from '@mui/icons-material/ViewSidebarOutlined';
import LibraryCommands from '@/components/Library/LibraryCommands';
import SettingsDialog from '@/components/Settings/SettingsDialog';
import SidebarBatches from '@/components/Sidebar/SidebarBatches';
import SidebarFolders from '@/components/Sidebar/SidebarFolders';
import StatusBar from '@/components/Window/StatusBar';
import { pageModule } from '@/modules';
import { useShellCommands } from '@/hooks/useShellCommands';
import { getShell } from '@/utils/desktopShell';
import { useAppStore } from '@/store/app';
import { useFoldersStore } from '@/store/folders';
import { useImagesStore } from '@/store/images';
import { useNotificationsStore } from '@/store/notifications';
import { useSessionStore } from '@/store/session';
import { STATUSBAR_HEIGHT, TITLEBAR_HEIGHT, hasTrafficLights } from '@/utils/windowFrame';

const DRAWER_WIDTH = 220;
const MINI_DRAWER_WIDTH = 60;
/** Wide enough for the macOS window buttons, which sit over the sidebar. */
const MINI_DRAWER_WIDTH_MAC = 80;

interface NavItem {
  label: string;
  path: string;
  icon: React.ReactNode;
}

const libraryNav: NavItem[] = [
  { label: 'Images', path: '/images', icon: <PhotoLibraryIcon /> },
  { label: 'Batches', path: '/batches', icon: <CollectionsIcon /> },
  { label: 'Recently deleted', path: '/deleted', icon: <DeletedIcon /> },
];

export default function Layout() {
  const navigate = useNavigate();
  const location = useLocation();
  const { sidebarOpen, toggleSidebar } = useAppStore();
  const passwordProtected = useSessionStore((s) => s.passwordProtected);
  const lock = useSessionStore((s) => s.lock);
  const { Frame, sidebarRows = [] } = pageModule;
  const currentFolderId = useFoldersStore((s) => s.currentFolderId);
  const toasts = useNotificationsStore((s) => s.toasts);
  const dismissToast = useNotificationsStore((s) => s.dismissToast);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const trafficLights = hasTrafficLights();
  // Windows and Linux have no menu bar under a hidden title bar: a button opens the same menu.
  const popupMenu = getShell()?.popupMenu;
  const menuButton =
    popupMenu && !trafficLights ? (
      <Tooltip title="Menu" placement="right">
        <IconButton
          size="small"
          onClick={() => void popupMenu()}
          aria-label="Menu"
          aria-haspopup="menu"
        >
          <MoreIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    ) : null;
  const miniWidth = trafficLights ? MINI_DRAWER_WIDTH_MAC : MINI_DRAWER_WIDTH;
  const drawerWidth = sidebarOpen ? DRAWER_WIDTH : miniWidth;

  /** The Images row is the library's top: leave the folder that was open, and what was selected in it. */
  const openLibrary = (path: string) => {
    if (path === '/images') {
      useImagesStore.getState().clearSelection();
      useFoldersStore.getState().clearFolderSelection();
      void useFoldersStore.getState().navigateToFolder(null);
    }
    navigate(path);
  };

  // Focus main content on route change for screen reader users (SC 2.4.3)
  useEffect(() => {
    mainRef.current?.focus({ preventScroll: true });
  }, [location.pathname]);

  // The desktop app's menu bar (the library's own commands are `LibraryCommands`').
  useShellCommands((command) => {
    if (command === 'go-images') navigate('/images');
    else if (command === 'go-batches') navigate('/batches');
    else if (command === 'new-batch') navigate('/batches', { state: { create: 'batch' } });
    else if (command === 'new-folder') navigate('/images', { state: { create: 'folder' } });
    else if (command === 'toggle-sidebar') toggleSidebar();
    else if (command === 'settings') setSettingsOpen(true);
    else if (command === 'lock' && passwordProtected) void lock();
  });

  /** A row at the foot of the sidebar: named when the sidebar is open, a tooltip when not. */
  const row = (
    label: string,
    icon: React.ReactNode,
    onClick: () => void,
    extra: { selected?: boolean; current?: boolean; popup?: boolean } = {},
  ) => {
    const button = (
      <ListItem key={label} disablePadding sx={{ display: 'block' }}>
        <ListItemButton
          onClick={onClick}
          selected={extra.selected}
          aria-current={extra.current ? 'page' : undefined}
          aria-haspopup={extra.popup ? 'dialog' : undefined}
          aria-label={sidebarOpen ? undefined : label}
          sx={{
            mx: sidebarOpen ? 1 : 0.5,
            my: 0.25,
            minHeight: 36,
            justifyContent: sidebarOpen ? 'initial' : 'center',
            px: 1.5,
          }}
        >
          <ListItemIcon
            sx={{ minWidth: 0, mr: sidebarOpen ? 1.5 : 'auto', justifyContent: 'center' }}
          >
            {icon}
          </ListItemIcon>
          {sidebarOpen && <ListItemText primary={label} />}
        </ListItemButton>
      </ListItem>
    );
    return sidebarOpen ? (
      button
    ) : (
      <Tooltip key={label} title={label} placement="right" arrow>
        {button}
      </Tooltip>
    );
  };

  const sidebarToggle = (
    <Tooltip title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'} placement="right">
      <IconButton size="small" onClick={toggleSidebar} aria-label="Toggle sidebar">
        <SidebarIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  );

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      {/* Skip navigation link (SC 2.4.1) */}
      <Box
        component="a"
        href="#main-content"
        sx={{
          position: 'absolute',
          left: '-9999px',
          top: 'auto',
          width: '1px',
          height: '1px',
          overflow: 'hidden',
          zIndex: (t) => t.zIndex.tooltip + 1,
          '&:focus': {
            position: 'fixed',
            top: 8,
            left: 8,
            width: 'auto',
            height: 'auto',
            overflow: 'visible',
            backgroundColor: 'background.paper',
            color: 'text.primary',
            px: 2,
            py: 1,
            borderRadius: 1,
            boxShadow: 3,
            fontSize: '0.875rem',
            fontWeight: 600,
          },
        }}
      >
        Skip to main content
      </Box>

      <Drawer
        variant="permanent"
        sx={{
          width: drawerWidth,
          flexShrink: 0,
          '& .MuiDrawer-paper': {
            width: drawerWidth,
            boxSizing: 'border-box',
            borderRight: '1px solid',
            borderColor: 'divider',
            overflowX: 'hidden',
          },
        }}
      >
        <Box component="nav" sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
          {/* The top of the sidebar is title bar: a handle for the window */}
          <Box
            sx={{
              height: TITLEBAR_HEIGHT,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: sidebarOpen ? 'space-between' : 'center',
              px: 1,
              WebkitAppRegion: 'drag',
            }}
          >
            {menuButton}
            {/* Beside the menu button when there is room; below the title bar row when not */}
            {!trafficLights && sidebarOpen && sidebarToggle}
            {!trafficLights && !sidebarOpen && !menuButton && sidebarToggle}
          </Box>
          {/* On macOS the window buttons take the title bar row, and a collapsed sidebar has no room */}
          {(trafficLights || (!sidebarOpen && menuButton)) && (
            <Box
              sx={{ display: 'flex', justifyContent: sidebarOpen ? 'flex-end' : 'center', px: 1 }}
            >
              {sidebarToggle}
            </Box>
          )}

          <Box sx={{ overflow: 'auto', flexGrow: 1 }}>
            <List
              subheader={
                sidebarOpen ? (
                  <ListSubheader sx={{ lineHeight: '32px', fontSize: '0.75rem', fontWeight: 600 }}>
                    Library
                  </ListSubheader>
                ) : undefined
              }
            >
              {libraryNav
                .flatMap((item) => [item, ...sidebarRows.filter((row) => row.after === item.path)])
                .map((item) => {
                  // With a folder open, the folder is the place: Images is the library's top.
                  const active =
                    location.pathname.startsWith(item.path) &&
                    !(
                      item.path === '/images' &&
                      location.pathname === '/images' &&
                      currentFolderId
                    );
                  return row(item.label, item.icon, () => openLibrary(item.path), {
                    selected: active,
                    current: active,
                  });
                })}
            </List>
            {/* Folders and batches are shortcuts into the pages: with the sidebar narrow there is no room */}
            {sidebarOpen && (
              <>
                <SidebarFolders />
                <SidebarBatches />
              </>
            )}
          </Box>

          <Divider />
          <List>
            {row('Settings', <SettingsIcon />, () => setSettingsOpen(true), { popup: true })}
            {/* Without a password there is nothing to lock behind */}
            {passwordProtected && row('Lock', <LockIcon />, () => void lock())}
          </List>
        </Box>
      </Drawer>

      <Box
        sx={{
          flexGrow: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          minHeight: '100vh',
        }}
      >
        <Box
          component="main"
          id="main-content"
          ref={mainRef}
          tabIndex={-1}
          sx={{
            outline: 'none',
            flexGrow: 1,
            // A flex item is as wide as its longest unbreakable line unless told otherwise: a long
            // batch or file name would push the page past the window instead of being cut off.
            minWidth: 0,
            p: 3,
            backgroundColor: 'background.default',
            // With the status bar under it, the two make exactly one window: the page never scrolls for them
            minHeight: `calc(100vh - ${STATUSBAR_HEIGHT}px)`,
            boxSizing: 'border-box',
          }}
        >
          <Outlet />
        </Box>
        <StatusBar pathname={location.pathname} />
      </Box>

      <LibraryCommands />
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      {Frame && <Frame />}

      {/* Toast notifications */}
      {toasts.length > 0 && (
        <Snackbar
          open
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
          onClose={() => dismissToast(toasts[0].id)}
        >
          <Alert
            onClose={() => dismissToast(toasts[0].id)}
            severity={toasts[0].severity}
            variant="filled"
            sx={{ width: '100%' }}
          >
            {toasts[0].message}
          </Alert>
        </Snackbar>
      )}
    </Box>
  );
}
