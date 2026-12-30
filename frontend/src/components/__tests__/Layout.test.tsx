// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ImageprepShell, ShellCommand } from '@/utils/desktopShell';
import { setPageModule } from '@/modules';
import { useFoldersStore } from '@/store/folders';
import { useImagesStore } from '@/store/images';

// Mutable mock state across tests.
let mockPathname = '/images';
let mockSidebarOpen = true;
let mockPasswordProtected = false;
let mockToasts: Array<{ id: string; message: string; severity: string }> = [];

const mockNavigate = vi.fn();
const mockToggleSidebar = vi.fn();
const mockLock = vi.fn();
const mockDismissToast = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useLocation: () => ({ pathname: mockPathname, search: '', hash: '', state: null, key: 'k' }),
    Outlet: () => <div data-testid="outlet" />,
  };
});

vi.mock('@/components/Settings/SettingsDialog', () => ({
  default: ({ open }: { open: boolean }) => (open ? <div>Settings dialog</div> : null),
}));

vi.mock('@/store/app', () => ({
  useAppStore: () => ({
    sidebarOpen: mockSidebarOpen,
    toggleSidebar: mockToggleSidebar,
  }),
}));

vi.mock('@/store/auth', () => ({
  useAuthStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) => selector({ orgId: 'org-1' }),
    { getState: () => ({ orgId: 'org-1' }) },
  ),
}));

vi.mock('@/store/session', () => ({
  useSessionStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ passwordProtected: mockPasswordProtected, lock: mockLock }),
}));

vi.mock('@/store/notifications', () => ({
  useNotificationsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      toasts: mockToasts,
      dismissToast: mockDismissToast,
    }),
}));

import Layout from '../Layout';

function renderLayout() {
  return render(
    <MemoryRouter>
      <Layout />
    </MemoryRouter>,
  );
}

/** A shell whose menu bar the test works. */
const listeners = new Set<(command: ShellCommand) => void>();
const choose = (command: ShellCommand) => act(() => listeners.forEach((hear) => hear(command)));
const menuShell = () => {
  window.imageprepShell = {
    importImages: vi.fn(),
    onCommand: (hear: (command: ShellCommand) => void) => {
      listeners.add(hear);
      return () => listeners.delete(hear);
    },
  } as unknown as ImageprepShell;
};

// Layout is a heavyweight component (MUI Drawer + Snackbar + Tooltips). When the full test suite
// runs concurrently, the per-test budget can exceed the default 5s; widen it just for this file.
describe('Layout', { timeout: 15_000 }, () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
    delete window.imageprepShell;
    mockPathname = '/images';
    mockSidebarOpen = true;
    mockPasswordProtected = false;
    mockToasts = [];
    setPageModule({});
  });

  afterEach(() => {
    useFoldersStore.getState().reset();
    useImagesStore.getState().reset();
    delete window.imageprepShell;
  });

  describe('the sidebar', () => {
    it('lists the library, with no dashboard, account or app header', () => {
      renderLayout();
      for (const name of [/images/i, /batches/i, /recently deleted/i]) {
        expect(screen.getByRole('button', { name })).toBeInTheDocument();
      }
      expect(screen.queryByRole('button', { name: /dashboard|user menu|profile/i })).toBeNull();
      expect(screen.queryByText('ImagePrep')).toBeNull();
      expect(screen.queryByRole('banner')).toBeNull();
    });

    it('leaves the open folder, and the selection made in it, when the Images row is chosen', () => {
      const navigateToFolder = vi.fn();
      const clearSelection = vi.fn();
      useFoldersStore.setState({ currentFolderId: 'f1', navigateToFolder });
      useImagesStore.setState({ clearSelection });
      renderLayout();
      fireEvent.click(screen.getByRole('button', { name: 'Images' }));
      expect(navigateToFolder).toHaveBeenCalledWith(null);
      expect(clearSelection).toHaveBeenCalled();
      expect(mockNavigate).toHaveBeenCalledWith('/images');
    });

    it('does not mark Images while a folder is open on the library page: the folder is the place', () => {
      mockPathname = '/images';
      useFoldersStore.setState({ currentFolderId: 'f1' });
      renderLayout();
      expect(screen.getByRole('button', { name: 'Images' })).not.toHaveAttribute('aria-current');
      useFoldersStore.setState({ currentFolderId: null });
      cleanup();
      renderLayout();
      expect(screen.getByRole('button', { name: 'Images' })).toHaveAttribute(
        'aria-current',
        'page',
      );
    });

    it('navigates from an item', () => {
      renderLayout();
      fireEvent.click(screen.getByRole('button', { name: /batches/i }));
      expect(mockNavigate).toHaveBeenCalledWith('/batches');
    });

    it('marks the page shown', () => {
      mockPathname = '/batches/abc-123';
      renderLayout();
      expect(screen.getByRole('button', { name: /batches/i })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(screen.getByRole('button', { name: /images/i })).not.toHaveAttribute('aria-current');
    });

    it('puts a module’s rows where they say, and marks one as it does its own', () => {
      setPageModule({
        sidebarRows: [{ label: 'Sketches', path: '/sketches', icon: null, after: '/images' }],
      });
      mockPathname = '/sketches/1';
      renderLayout();
      const names = screen
        .getAllByRole('button')
        .map((button) => button.textContent)
        .filter((name) => ['Images', 'Sketches', 'Batches', 'Recently deleted'].includes(name));
      expect(names).toEqual(['Images', 'Sketches', 'Batches', 'Recently deleted']);
      const row = screen.getByRole('button', { name: 'Sketches' });
      expect(row).toHaveAttribute('aria-current', 'page');
      fireEvent.click(row);
      expect(mockNavigate).toHaveBeenCalledWith('/sketches');
    });

    it('keeps each name when collapsed, without the section header', () => {
      mockSidebarOpen = false;
      renderLayout();
      expect(screen.queryByText('Library')).toBeNull();
      for (const name of ['Images', 'Batches', 'Settings']) {
        expect(screen.getByRole('button', { name })).toBeInTheDocument();
      }
    });

    it('is shown and hidden by its own button', () => {
      renderLayout();
      fireEvent.click(screen.getByRole('button', { name: 'Toggle sidebar' }));
      expect(mockToggleSidebar).toHaveBeenCalledOnce();
    });

    it('opens Settings, and offers Lock only to an account with a password', () => {
      renderLayout();
      expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull();
      expect(screen.queryByText('Settings dialog')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      expect(screen.getByText('Settings dialog')).toBeInTheDocument();
    });

    it('locks from its foot when the account has a password', () => {
      mockPasswordProtected = true;
      renderLayout();
      fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
      expect(mockLock).toHaveBeenCalledOnce();
    });
  });

  describe('the menu bar', () => {
    beforeEach(menuShell);

    it.each<[ShellCommand, unknown[]]>([
      ['go-images', ['/images']],
      ['go-batches', ['/batches']],
      ['new-batch', ['/batches', { state: { create: 'batch' } }]],
      ['new-folder', ['/images', { state: { create: 'folder' } }]],
    ])('goes where %s says', (command, args) => {
      renderLayout();
      choose(command);
      expect(mockNavigate).toHaveBeenCalledWith(...args);
    });

    it('hides the sidebar and opens Settings', () => {
      renderLayout();
      choose('toggle-sidebar');
      expect(mockToggleSidebar).toHaveBeenCalledOnce();
      choose('settings');
      expect(screen.getByText('Settings dialog')).toBeInTheDocument();
    });

    it('locks only an account with a password', () => {
      renderLayout();
      choose('lock');
      expect(mockLock).not.toHaveBeenCalled();
    });

    it('locks from the menu when there is one', () => {
      mockPasswordProtected = true;
      renderLayout();
      choose('lock');
      expect(mockLock).toHaveBeenCalledOnce();
    });

    it('is not listened to once the app is locked and the layout gone', () => {
      const { unmount } = renderLayout();
      expect(listeners.size).toBeGreaterThan(0);
      unmount();
      expect(listeners.size).toBe(0);
    });
  });
  describe('the menu button', () => {
    it('is there, and opens the application menu, where the title bar has taken the menu bar', () => {
      const popupMenu = vi.fn().mockResolvedValue(undefined);
      window.imageprepShell = { importImages: vi.fn(), popupMenu } as unknown as ImageprepShell;
      renderLayout();
      fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
      expect(popupMenu).toHaveBeenCalledWith();
    });

    it('is not shown in a browser', () => {
      renderLayout();
      expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull();
    });
  });

  it('mounts what a module adds to the window, once', () => {
    const Frame = () => <div>Added frame</div>;
    renderLayout();
    expect(screen.queryByText('Added frame')).toBeNull();
    cleanup();
    setPageModule({ Frame });
    renderLayout();
    expect(screen.getAllByText('Added frame')).toHaveLength(1);
  });

  describe('the page', () => {
    it('renders a "Skip to main content" link for accessibility', () => {
      renderLayout();
      expect(screen.getByText(/skip to main content/i)).toBeInTheDocument();
    });

    it('renders the Outlet for the matched route', () => {
      renderLayout();
      expect(screen.getByTestId('outlet')).toBeInTheDocument();
    });
  });

  describe('toasts', () => {
    it('renders the first toast message when toasts are present', () => {
      mockToasts = [{ id: 't1', message: 'Hello world', severity: 'success' }];
      renderLayout();
      expect(screen.getByText('Hello world')).toBeInTheDocument();
    });

    it('does NOT render a Snackbar when there are no toasts', () => {
      renderLayout();
      // No alert role when no toasts.
      const alerts = screen.queryAllByRole('alert');
      expect(alerts.length).toBe(0);
    });
  });
});
