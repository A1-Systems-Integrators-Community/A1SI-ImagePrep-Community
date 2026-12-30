// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The Electron glue: one window, the policies of `policy/` on its session, and the engine. In both modes the page asks its
 * own origin and this process answers: the UI's files (in dev, the dev server's) and the engine, which is never named to
 * the page. The page is told where the engine stands (`sidecar/state.ts`) and waits; it never has to guess.
 */
import {
  app,
  BrowserWindow,
  Menu,
  nativeTheme,
  net,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  systemPreferences,
} from 'electron';
import path from 'node:path';
import {
  APP_ORIGIN,
  APP_SCHEME,
  forwardToSidecar,
  isApiNavigation,
  isApiPath,
  serveUi,
} from './app-protocol';
import { isFromApp, type Dialogs, type IpcEventLike } from './bridge/handlers';
import { PROGRESS_CHANNEL } from './bridge/progress';
import { engineBusy, engineWork } from './bridge/main-call';
import {
  nativeDialogs,
  registerBridge,
  registerEngineState,
  registerFrame,
} from './bridge/register';
import { APP_NAME } from './branding';
import { sendCommand, sendToApp } from './commands';
import { editMenu } from './edit-menu';
import { preloadArguments, type ShellModule } from './modules';
import { frameOptions, overlay, windowColor } from './frame';
import { raise } from './instance';
import { keepAwake, progressMark } from './keep-awake';
import type { OpenedFiles } from './opened';
import { onPageGone, onPageStuck } from './page-crash';
import { recover } from './recovery';
import { withoutTokens } from './policy/headers';
import {
  isNavigationAllowed,
  isPermissionGranted,
  isRequestAllowed,
  type RequestRules,
} from './policy/navigation';
import type { Location } from './policy/url';
import { lastFolders, saveAppearance } from './remembered';
import type { SidecarCommand } from './sidecar/command';
import { runOfflineRestore } from './sidecar/offline-restore';
import { ENGINE_CHANNEL, engineView, type EngineView } from './sidecar/state';
import { Supervisor, type SidecarState, type SupervisorOptions } from './sidecar/supervisor';
import { createTrayWait, type MakeTray } from './tray';
import { DEFAULT_SIZE, load as loadState, restore, save } from './window-state';

interface CommonConfig {
  sidecar: SidecarCommand;
  /** The profile's secrets (handshake only). */
  secrets?: Record<string, string>;
  /** The engine's data folder. */
  dataDir: string;
  /** The folder that all profiles of this install share (`profiles.ts`). */
  installDir: string;
  /** The app's own folder, other profiles included, which no download goes into. */
  appFolder: string;
  onState?: (state: SidecarState) => void;
}

export type ShellConfig = CommonConfig &
  (
    | {
        /** `make desktop-dev`: the UI comes from the dev server, at an address of its own. */
        mode: 'dev';
        uiOrigin: string;
        navigation: readonly Location[];
        requestOrigins: readonly string[];
      }
    | {
        mode: 'desktop';
        /** The folder served at `app://imageprep/`. */
        uiRoot: string;
      }
  );

export interface ShellOptions {
  devTools: boolean;
  /** What a module adds (`modules.ts`). */
  module?: ShellModule;
  /** Tests only: main.ts never passes them. */
  dialogs?: Dialogs;
  engine?: Partial<SupervisorOptions>;
  /** Restarts the app after a restore; without it another engine starts and the page is loaded again. */
  restart?: () => void;
  /** The window icon (Windows and Linux; macOS takes the app's own). */
  icon?: string;
  /** Where the window's size and place are kept between launches; without it the window opens at the default. */
  stateFile?: string;
  /** Where the appearance chosen in the app is kept, for the first thing the next launch draws. */
  appearanceFile?: string;
  /** Where the file dialogs' last folders are kept: the profile's own. */
  foldersFile?: string;
  /** Library files the system gives the app (`opened.ts`), and the profile's name when there are more than one. */
  opened?: OpenedFiles;
  profile?: string;
  /** The tray a closed window waits behind while work runs; without it, closing just closes. */
  tray?: MakeTray;
  /** Tests only: what a closed, idle window does (the app quits), and how often the waiting one looks again. */
  quit?: () => void;
  trayPollMs?: number;
}

export interface Shell {
  /** The origin of the page in `window`: the app protocol's, or the dev server's. */
  origin: string;
  window: BrowserWindow;
  supervisor: Supervisor;
  /** A library file waits: the window comes forward and its page may ask about it. */
  offerOpened(): void;
  /** Whether an import, export, download or restore is under way. */
  working(): boolean;
  /** Whether the engine's queue holds work; null when it is there and doesn't answer. */
  queued(): Promise<boolean | null>;
  stop(): Promise<void>;
}

/** Must run before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
  ]);
}

function guardSession(origin: string, requests: RequestRules): void {
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest((details, callback) => {
    // A navigation to /api/ never reaches the forwarder, which would add the launch token to a top-level page.
    const cancel =
      isApiNavigation(details.url, details.resourceType, origin) ||
      !isRequestAllowed(details.url, requests);
    callback({ cancel });
  });
  // No URL filter: every request passes here, so none keeps a header it must not carry.
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    callback({ requestHeaders: withoutTokens(details.requestHeaders) });
  });
  // Nothing is saved but by the bridge's `download`, whose dialog main opens. A script in the page could else have the
  // system's own save dialog offer a file of its making.
  ses.on('will-download', (event) => event.preventDefault());
  ses.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(isPermissionGranted(permission));
  });
  ses.setPermissionCheckHandler((_contents, permission) => isPermissionGranted(permission));
  ses.setDevicePermissionHandler(() => false);
}

/** Keeps the window's size, place and maximized state in `file` as it changes, and once more as it closes. */
function rememberWindow(window: BrowserWindow, file: string): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const write = () => {
    timer = null;
    // Fullscreen is the screen, not the window's own size; a minimized window still has its normal bounds
    if (window.isDestroyed() || window.isFullScreen()) return;
    // The normal bounds: where the window goes back to from maximized, not the screen-sized ones.
    save(file, { ...window.getNormalBounds(), maximized: window.isMaximized() });
  };
  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(write, 500);
  };
  window.on('resize', later);
  window.on('move', later);
  window.on('maximize', later);
  window.on('unmaximize', later);
  window.on('close', () => {
    if (timer) clearTimeout(timer);
    write();
  });
}

/** How the window's own parts look now: `frame.ts` takes it apart. */
const look = () => {
  const contrast =
    process.platform === 'win32' && nativeTheme.inForcedColorsMode
      ? {
          color: systemPreferences.getColor('window').slice(0, 7),
          symbolColor: systemPreferences.getColor('window-text').slice(0, 7),
        }
      : null;
  return [process.platform, nativeTheme.shouldUseDarkColors, contrast] as const;
};

function createWindow(
  devTools: boolean,
  origin: string,
  navigation: readonly Location[],
  module: ShellModule,
  icon?: string,
  stateFile?: string,
): BrowserWindow {
  const placed = stateFile
    ? restore(
        loadState(stateFile),
        // The primary screen first: a window with nowhere saved to go opens there
        [screen.getPrimaryDisplay(), ...screen.getAllDisplays()].map((display) => display.workArea),
      )
    : { ...DEFAULT_SIZE, maximized: false };
  const window = new BrowserWindow({
    ...(icon ? { icon } : {}),
    width: placed.width,
    height: placed.height,
    ...(placed.x !== undefined && placed.y !== undefined ? { x: placed.x, y: placed.y } : {}),
    // A maximized window is maximized before it is shown, so it never paints at the other size first
    show: !placed.maximized,
    title: APP_NAME,
    // No system title bar: the page's top row is it (`frame.ts`).
    ...frameOptions(...look()),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      // Functions that open native dialogs (bridge/, the page's only way to name a file), the window's appearance
      // and menu button, and the menu bar's commands.
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: preloadArguments(module),
      // Its dictionaries are downloaded from a third party on Windows and Linux.
      spellcheck: false,
      devTools,
    },
  });
  const contents = window.webContents;
  const hold = (event: { preventDefault(): void; url: string }) => {
    // One to the API is stopped here, so that the page stays; the request filter would leave an error page in its place
    const api = isApiNavigation(event.url, 'mainFrame', origin);
    if (api || !isNavigationAllowed(event.url, navigation)) event.preventDefault();
  };
  contents.on('will-frame-navigate', hold);
  contents.on('will-redirect', hold);
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  // Electron shows no context menu of its own: text gets the standard one (cut, copy, paste), nothing else does.
  contents.on('context-menu', (_event, params) => {
    const template = editMenu(params);
    if (template) Menu.buildFromTemplate(template).popup({ window });
  });
  if (placed.maximized) {
    window.maximize();
    window.show();
  }
  if (stateFile) rememberWindow(window, stateFile);
  return window;
}

/**
 * Out of sight, still running. macOS leaves a black space behind a hidden fullscreen window, so it leaves fullscreen
 * first, and is hidden then only if it is still `wanted`.
 */
function hide(window: BrowserWindow, wanted: () => boolean): void {
  if (!window.isFullScreen()) return window.hide();
  window.once('leave-full-screen', () => {
    if (wanted()) window.hide();
  });
  window.setFullScreen(false);
}

/** The dev server may still be starting when the window opens; a package's own files are always there. */
const LOAD_TRIES = 120;

function load(window: BrowserWindow, url: string, tries = 1): void {
  window.loadURL(url).catch((error: Error) => {
    if (window.isDestroyed()) return;
    if (tries < 2 || !error.message.includes('ERR_CONNECTION_REFUSED')) {
      console.error(`could not load: ${error.message}`);
      return;
    }
    setTimeout(() => !window.isDestroyed() && load(window, url, tries - 1), 500);
  });
}

export function startShell(config: ShellConfig, options: ShellOptions): Shell {
  const dev = config.mode === 'dev';
  const origin = dev ? config.uiOrigin : APP_ORIGIN;
  /** The library was replaced (a restore): what the page shows is the old one's, so it is loaded again. */
  let loadAgain = false;
  /** A restore offered when the engine gave up runs beside the bridge. */
  let recovering = false;
  let stopped = false;
  const workingWith = (bridged: { working(): boolean }) => () => recovering || bridged.working();
  /** Whether the window waits in the tray: only then does a bad result bring it up over other windows. */
  let inTray = () => false;
  const bridge = (window: BrowserWindow, supervisor: Supervisor, dialogs: Dialogs) => {
    const registered = registerBridge({
      allowedOrigins: [origin],
      windowId: () => window.webContents.id,
      session: () => supervisor.session,
      ready: () => supervisor.ready(),
      dialogs,
      dataDir: config.dataDir,
      appFolder: config.appFolder,
      opened: options.opened,
      profile: options.profile,
      module: options.module,
      restart:
        options.restart ??
        (() => {
          loadAgain = true;
          void supervisor.replace();
        }),
      progress: (state) => {
        sendToApp(window, [origin], PROGRESS_CHANNEL, state);
        mark.transfer(state);
      },
      unseen: () => {
        if (inTray()) raise(window);
      },
    });
    // Committed, so before the new page's first call; a crash that is not reloaded is told by neither
    window.webContents.on('render-process-gone', () => registered.pageGone());
    window.webContents.on('did-navigate', () => registered.pageGone());
    const fromApp = (event: IpcEventLike) => isFromApp(event, window.webContents.id, [origin]);
    const disposeState = registerEngineState(fromApp, () => view);
    const disposeFrame = registerFrame({
      fromApp,
      setThemeSource: (appearance) => {
        nativeTheme.themeSource = appearance;
        if (options.appearanceFile) saveAppearance(options.appearanceFile, appearance);
      },
      popup: (closed) => {
        const menu = Menu.getApplicationMenu();
        if (menu) menu.popup({ window, callback: closed });
        else closed();
      },
      focused: () => window.isFocused(),
      // macOS and Windows have one; Linux's answer is nothing
      readAccent: () =>
        process.platform === 'darwin' || process.platform === 'win32'
          ? systemPreferences.getAccentColor()
          : '',
    });
    // The window buttons follow the appearance, the system's or the one chosen in the app.
    const repaint = () => {
      if (window.isDestroyed()) return;
      window.setBackgroundColor(windowColor(...look()));
      if (process.platform !== 'darwin') window.setTitleBarOverlay(overlay(...look()));
    };
    nativeTheme.on('updated', repaint);
    const disposeAll = () => {
      nativeTheme.removeListener('updated', repaint);
      disposeFrame();
      disposeState();
      return registered.dispose();
    };
    window.once('closed', () => void disposeAll());
    const { working, refuseOpened } = registered;
    return { working, refuseOpened, dispose: disposeAll };
  };
  /** Closing the window while work runs leaves the app in the tray (`tray.ts`). Returns what undoes it. */
  const waitInTray = (window: BrowserWindow, supervisor: Supervisor, working: () => boolean) => {
    if (!options.tray) return () => {};
    const wait = createTrayWait({
      working,
      queued: () => (supervisor.replacing ? Promise.resolve(null) : engineBusy(supervisor.session)),
      ready: () => supervisor.session !== null || supervisor.replacing,
      // Not `isMinimized`: a window hidden while minimized still says so on Windows
      shown: () => !window.isDestroyed() && window.isVisible(),
      hide: () => hide(window, () => wait.waiting()),
      open: () => raise(window),
      quit: options.quit ?? (() => app.quit()),
      icon: options.tray,
      everyMs: options.trayPollMs,
    });
    inTray = () => wait.waiting();
    const quitting = () => wait.quitting();
    app.on('before-quit', quitting);
    window.on('close', (event) => wait.closing(event));
    return () => {
      app.removeListener('before-quit', quitting);
      wait.quitting();
    };
  };
  /** An engine that could not be kept running is said so in a dialog, with the reason and the ways out. */
  const watch = (state: SidecarState, supervisor: Supervisor, dialogs: Dialogs) => {
    config.onState?.(state);
    if (state.status !== 'failed') return;
    void recover(state.exitCode, {
      dialogs,
      backupsDir: path.join(config.dataDir, 'backups'),
      restore: async (name) => {
        recovering = true;
        try {
          const code = await runOfflineRestore(config.sidecar, name, (line) =>
            console.error(`[sidecar] ${line}`),
          );
          if (code === 0) loadAgain = true;
          return code;
        } finally {
          recovering = false;
        }
      },
      retry: () => {
        // Not after this shell gave way to another profile's
        if (!stopped) supervisor.start({ fresh: loadAgain });
      },
      quit: () => app.quit(),
    });
  };
  /** A page whose process died, or that hangs, is loaded again from the app's first page, if the person says so. */
  const watchPage = (window: BrowserWindow, url: string, dialogs: Dialogs) => {
    const contents = window.webContents;
    const alive = () => !window.isDestroyed();
    const log = (line: string) => console.error(line);
    // Main ended the page's process itself, to load the page again: nobody is told of a crash
    let ended = false;
    const gone = onPageGone({
      ask: () => dialogs.pageFailed(),
      reload: () => load(window, url),
      quit: () => app.quit(),
      alive,
      log,
    });
    const page = onPageStuck({
      ask: (answered) => dialogs.pageStuck(answered),
      reload: () => {
        ended = true;
        contents.forcefullyCrashRenderer();
      },
      alive,
      log,
    });
    window.on('unresponsive', () => void page.stuck());
    window.on('responsive', () => page.answers());
    contents.on('render-process-gone', (_event, details) => {
      page.answers();
      if (!ended) {
        void gone(details.reason);
        return;
      }
      // Only now: a load begun while the process was going would go with it
      ended = false;
      load(window, url);
    });
    // Without it the page has no way to the native dialogs
    contents.on('preload-error', (_event, _file, error) =>
      log(`[shell] the preload failed: ${error.message}`),
    );
  };
  const window = createWindow(
    options.devTools,
    origin,
    dev ? config.navigation : [{ origin, pathPrefix: '/' }],
    options.module ?? {},
    options.icon,
    options.stateFile,
  );
  const mark = progressMark((value) => {
    if (!window.isDestroyed()) window.setProgressBar(value);
  });
  const page = `${origin}/`;
  const dialogs = options.dialogs ?? nativeDialogs(window, lastFolders(options.foldersFile));
  let view: EngineView = { status: 'opening', step: 'opening' };
  const supervisor: Supervisor = new Supervisor({
    ...options.engine,
    command: config.sidecar,
    secrets: config.secrets,
    allowedOrigin: origin,
    installDir: config.installDir,
    log: (line) => console.error(`[sidecar] ${line}`),
    onState: (state) => {
      view = engineView(state);
      sendToApp(window, [origin], ENGINE_CHANNEL, view);
      watch(state, supervisor, dialogs);
      if (state.status === 'ready' && loadAgain && !window.isDestroyed()) {
        loadAgain = false;
        load(window, page);
      }
    },
  });

  // The page calls `/api/` on its own origin and this handler asks the engine, with the token: the page never holds one,
  // and no address of the engine's exists for it. The rest is the UI: files of ours, or the dev server's answer.
  const scheme = dev ? 'http' : APP_SCHEME;
  const ui = (request: Request): Response | Promise<Response> =>
    dev
      ? net.fetch(request, { bypassCustomProtocolHandlers: true })
      : serveUi(request.url, config.uiRoot);
  protocol.handle(scheme, (request) => {
    const url = new URL(request.url);
    const ours = `${url.protocol}//${url.host}` === origin;
    return ours && isApiPath(url.pathname) ? forwardToSidecar(request, supervisor) : ui(request);
  });
  guardSession(origin, {
    origins: dev ? config.requestOrigins : [origin],
    devtools: options.devTools,
  });
  const bridged = bridge(window, supervisor, dialogs);
  const endWait = waitInTray(window, supervisor, workingWith(bridged));
  // Null, not idle, while one engine takes the place of another: what was queued still is
  const work = async () => {
    if (supervisor.session) return engineWork(supervisor.session);
    return supervisor.replacing ? null : { busy: false, progress: null };
  };
  const letSleep = keepAwake({
    working: workingWith(bridged),
    queued: work,
    progress: mark.jobs,
    hold: () => {
      const id = powerSaveBlocker.start('prevent-app-suspension');
      return () => powerSaveBlocker.stop(id);
    },
  });
  watchPage(window, page, dialogs);
  // The package check (engine/tools/package-launch.mjs) reads this line: the handler served the built UI, whose index.html
  // has a title. The title is the only page content logged.
  window.webContents.on('did-finish-load', () =>
    console.error(`[shell] ui loaded: ${JSON.stringify(window.webContents.getTitle())}`),
  );
  // At once: the page says that the library is being opened, and its first question waits for the engine.
  supervisor.start();
  load(window, page, dev ? LOAD_TRIES : 1);
  return {
    window,
    origin,
    supervisor,
    offerOpened: () => {
      raise(window);
      // A page that is locked, or not there yet, hears nothing: it asks for itself once it is unlocked
      if (!bridged.refuseOpened()) sendCommand(window, [origin], 'open-library');
    },
    working: workingWith(bridged),
    queued: async () => (await work())?.busy ?? null,
    stop: async () => {
      stopped = true;
      endWait();
      letSleep();
      await bridged.dispose();
      await supervisor.stop();
      // Under `make desktop-dev` another profile's shell takes its place in this process
      protocol.unhandle(scheme);
    },
  };
}
