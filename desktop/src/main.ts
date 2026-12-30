// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Two modes. Desktop (every packaged app): the UI from `app://imageprep/`, the backend the Node engine's sidecar this
 * process starts. Dev (`electron . --dev`, unpackaged only): the UI from the Vite dev server, the backend the same
 * sidecar from the checkout. No environment variable changes either. A start that is refused says so in a dialog: a double
 * click on an app that exits silently looks like a crash.
 */
import { app, BrowserWindow, dialog, Menu, nativeTheme, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  aboutOptions,
  APP_ID,
  APP_NAME,
  DEV_DATA_FOLDER,
  dockIconFile,
  iconDirectory,
  iconFile,
  menuTemplate,
  trayTemplateFile,
} from './branding';
import { sendCommand } from './commands';
import { shellModule } from './modules.generated';
import { nativeTray } from './bridge/register';
import { holdSingleInstance, raise } from './instance';
import { offlineSwitches } from './policy/offline';
import { refusedSwitch } from './policy/switches';
import { onLostPromise, onMistake } from './mistake';
import { openedFiles, openedFromArgs } from './opened';
import { holdQuitUntilStopped } from './quit';
import { packagedPaths } from './packaged';
import { loadProfileSecrets, SecretsRefused } from './sidecar/secrets';
import { profileToOpen, Profiles, relaunchArgs } from './profiles';
import { APPEARANCE_FILE, FOLDERS_FILE, readAppearance } from './remembered';
import { askToSwitch, showProfiles } from './profiles-window';
import { registerAppScheme, startShell, type Shell, type ShellConfig } from './shell';
import { maySwitch } from './switch-profile';
import {
  ACCEPTANCE_FILE,
  needsAcceptance,
  readTerms,
  readWords,
  termsHash,
  writeAcceptance,
  type TermsWords,
} from './terms';
import { showTerms } from './terms-window';
import { STATE_FILE } from './window-state';

const dev = !app.isPackaged && process.argv.includes('--dev');
// desktop/dist/main.js -> the repository
const repo = path.resolve(__dirname, '..', '..');

async function config(dataDir: string, installDir: string): Promise<ShellConfig> {
  const appFolder = app.getPath('userData');
  if (app.isPackaged) {
    // The package carries the Node engine, its natives and the built UI. The state goes to stderr so a
    // launch from a terminal (CI) can see the sidecar come up; no token, secret or port.
    const paths = packagedPaths(process.resourcesPath, dataDir);
    return {
      mode: 'desktop',
      uiRoot: paths.uiRoot,
      sidecar: paths.command,
      secrets: await loadProfileSecrets(paths.dataDir, safeStorage),
      dataDir: paths.dataDir,
      installDir,
      appFolder,
      onState: (state) => console.error(`[shell] sidecar ${state.status}`),
    };
  }
  const devConfig = await import('./dev/dev-config.js');
  const paths = devConfig.devPaths(repo, process.platform, dataDir);
  // The engine holds no keychain: the secrets come from safeStorage here and travel in the handshake line.
  const secrets = await loadProfileSecrets(paths.dataDir, safeStorage);
  if (!dev) {
    // `electron .` from a checkout: the built frontend (npm --prefix frontend run build) and the project's engine.
    return {
      mode: 'desktop',
      uiRoot: path.join(repo, 'frontend', 'dist'),
      sidecar: paths.command,
      secrets,
      dataDir: paths.dataDir,
      installDir,
      appFolder,
    };
  }
  return {
    mode: 'dev',
    uiOrigin: devConfig.DEV_UI_ORIGIN,
    sidecar: paths.command,
    secrets,
    dataDir: paths.dataDir,
    installDir,
    appFolder,
    navigation: devConfig.DEV_NAVIGATION,
    requestOrigins: devConfig.DEV_REQUEST_ORIGINS,
  };
}

const icons = iconDirectory(app.isPackaged, process.resourcesPath, repo);

function menu(running: () => Shell | null, onSwitchProfile: () => void, profile?: string): void {
  const template = menuTemplate({
    platform: process.platform,
    packaged: app.isPackaged,
    onAbout: () => app.showAboutPanel(),
    onSwitchProfile,
    profile,
    views: shellModule.views,
    // Only ever the app's own window on its own page: the Terms window shows this menu too.
    onCommand: (command) => {
      const shell = running();
      if (!shell) return;
      // macOS keeps its menu bar while the window waits in the tray: a command's dialog needs the window
      raise(shell.window);
      sendCommand(shell.window, [shell.origin], command);
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * The Linux .deb has no installer screen, so a packaged Linux app shows the license once, before the sidecar starts or the
 * UI loads (macOS and Windows installers show it). Returns what to close once the window is up, or null to quit.
 */
async function termsGate(): Promise<{ close(): void } | null | 'accepted'> {
  if (!app.isPackaged || process.platform !== 'linux') return 'accepted';
  let text: string;
  let words: TermsWords;
  try {
    text = readTerms(path.join(process.resourcesPath, 'terms.txt'));
    words = readWords(path.join(process.resourcesPath, 'terms.json'));
  } catch (error) {
    console.error(`[shell] ${(error as Error).message}`);
    dialog.showErrorBox(
      `${APP_NAME} cannot start`,
      'Its license text is missing from this installation.',
    );
    return null;
  }
  const userData = app.getPath('userData');
  const file = path.join(userData, ACCEPTANCE_FILE);
  const hash = termsHash(text).slice(0, 12);
  if (!needsAcceptance(text, file)) return 'accepted';
  console.error(`[shell] terms ${hash} shown`);
  const window = showTerms(text, words, iconFile(icons, 512));
  if ((await window.answer) !== 'continue') {
    window.close();
    console.error(`[shell] terms ${hash} closed`);
    return null;
  }
  fs.mkdirSync(userData, { recursive: true });
  if (!writeAcceptance(file, text)) {
    window.close();
    dialog.showErrorBox(`${APP_NAME} cannot start`, 'Your answer could not be saved.');
    return null;
  }
  console.error(`[shell] terms ${hash} accepted`);
  return window;
}

function main(): void {
  const refused = app.isPackaged ? refusedSwitch((name) => app.commandLine.hasSwitch(name)) : null;
  if (refused) {
    console.error(`refusing to start with --${refused}`);
    // `showErrorBox` works before the app is ready. (A Chromium sandbox that cannot start ends the process before this code runs: nothing here can show that.)
    dialog.showErrorBox(
      `${APP_NAME} cannot start`,
      `It was started with --${refused}, which a packaged app refuses (the sandbox and the debugger stay on). Start it again without that switch.`,
    );
    app.exit(1);
    return;
  }
  // A double click on a file starts the app in that file's folder, where Windows also looks for a library it does not find
  // elsewhere. Its own from here on. (A checkout keeps the one it has: `electron .` starts again by it.)
  if (app.isPackaged) process.chdir(path.dirname(process.execPath));
  app.setName(APP_NAME);
  // Windows alone uses it, to group the windows with the installed shortcut; a checkout has no shortcut
  if (app.isPackaged) app.setAppUserModelId(APP_ID);
  // Until the app has a menu of its own (the Terms come first on Linux), it has none: Electron's links to its website
  Menu.setApplicationMenu(null);
  app.enableSandbox();
  // Before ready: Chromium reads them when its network service starts.
  for (const [name, value] of offlineSwitches(dev)) app.commandLine.appendSwitch(name, value);
  registerAppScheme();
  // Keeps a checkout's cookies, profiles and lock apart from an installed app's, and from a checkout's with another
  // identity: Electron would name the folder after package.json's `name`, whatever `setName` says.
  if (dev || (!app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')))
    app.setPath('userData', path.join(app.getPath('appData'), `${APP_NAME} Dev`));
  let shell: Shell | null = null;
  const opened = openedFiles({
    offer: () => shell?.offerOpened(),
    log: (line) => console.error(line),
  });
  // macOS says it so, and as the app starts: before anything that takes time
  app.on('open-file', (event, file) => {
    event.preventDefault();
    opened.arrive(file);
  });
  const given = openedFromArgs(process.argv);
  // After the name and the data folder, which the lock belongs to. The Terms window is raised like the main one.
  const window = () => BrowserWindow.getAllWindows()[0];
  if (!holdSingleInstance(app, { window, open: given, heard: opened.arrive })) {
    app.exit(0);
    return;
  }
  if (given) opened.arrive(given);

  /** The open profile, for a start again of the app's own. */
  let current: string | null = null;
  // True while no main window is open: the Terms or the picker closing must not end the app.
  let starting = true;
  const profiles = new Profiles(
    app.getPath('userData'),
    app.isPackaged
      ? path.join(app.getPath('userData'), 'data')
      : path.join(repo, '.dev', DEV_DATA_FOLDER),
  );
  const icon = process.platform === 'darwin' ? undefined : iconFile(icons, 512);

  const cannotStart = (error: Error) => {
    console.error(error.message);
    // SecretsRefused says what is wrong with the keychain in words for a person; any other failure is in the log.
    dialog.showErrorBox(
      `${APP_NAME} cannot start`,
      error instanceof SecretsRefused
        ? `The app cannot start: ${error.message}.`
        : 'The app could not start. Its log, when started from a terminal, says why.',
    );
    app.exit(1);
  };

  const log = (line: string) => console.error(line);
  // A terminal closed under the app: an error of its own for each line logged, and none of them is anyone's concern
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
  process.on(
    'uncaughtException',
    onMistake({
      ask: () => {
        const message = `${APP_NAME} has to close`;
        const detail =
          'Something went wrong inside it. Your library is safe. An import or export that was running is stopped.';
        if (!app.isReady()) {
          dialog.showErrorBox(message, detail);
          return 'quit';
        }
        const buttons = ['Open It Again', 'Quit'];
        const choice = { type: 'error', title: APP_NAME, message, detail, buttons } as const;
        return dialog.showMessageBoxSync({ ...choice, defaultId: 0, cancelId: 1 }) === 0
          ? 'again'
          : 'quit';
      },
      again: () => {
        // `make desktop-dev`'s dev server ends with this process, so there is nothing to open again
        if (dev) app.quit();
        else relaunch(current === null ? 'choose' : { profile: current });
      },
      quit: () => app.quit(),
      end: () => app.exit(1),
      log,
    }),
  );
  process.on('unhandledRejection', onLostPromise(log));
  // The graphics process and the like: Chromium starts another by itself, so there is nothing to ask anyone
  app.on('child-process-gone', (_event, { type, reason, exitCode }) =>
    log(`[shell] ${type} process gone: ${reason} (${exitCode})`),
  );

  /**
   * Opens the named profile, or the one chosen in the picker. False when that was closed: the app ends. `shown` is told
   * once a window is up.
   */
  const open = async (named: string | null, shown: () => void = () => {}): Promise<boolean> => {
    menu(
      () => shell,
      () => {},
    );
    let picker: { close(): void } | null = null;
    let id = named;
    if (id === null) {
      const chooser = showProfiles(profiles, { icon });
      picker = chooser;
      shown();
      id = await chooser.answer;
    }
    const dataDir = id === null ? null : profiles.dataDir(id);
    if (id === null || dataDir === null) return false;
    const all = profiles.list().profiles;
    const switching = () => {
      const running = shell;
      if (running) switchProfile(running).catch(cannotStart);
    };
    const name = all.length > 1 ? all.find((profile) => profile.id === id)?.name : undefined;
    menu(() => shell, switching, name);
    current = id;
    const again = { profile: id };
    shell = startShell(await config(dataDir, profiles.installDir), {
      devTools: !app.isPackaged,
      module: shellModule,
      icon,
      stateFile: path.join(app.getPath('userData'), STATE_FILE),
      appearanceFile: path.join(app.getPath('userData'), APPEARANCE_FILE),
      foldersFile: path.join(dataDir, FOLDERS_FILE),
      opened,
      profile: name,
      tray: nativeTray(icons, trayTemplateFile(app.isPackaged, process.resourcesPath, repo)),
      // A package restarts whole after a restore, in the same profile; a checkout restarts its sidecar (Vite dies
      // with its app).
      restart: app.isPackaged ? () => relaunch(again) : undefined,
    });
    starting = false;
    shown();
    picker?.close();
    return true;
  };

  let leaving = false;
  const relaunch = (to: 'choose' | { profile: string }) => {
    app.relaunch({ args: relaunchArgs(process.argv, to) });
    app.quit();
  };

  /** Leaves the open profile for the picker: the app starts again whole, so nothing of the one is left in the other. */
  const switchProfile = async (running: Shell): Promise<void> => {
    if (leaving) return;
    leaving = true;
    // macOS keeps its menu bar while the window waits in the tray
    raise(running.window);
    if (!(await maySwitch(running, askToSwitch(running, shellModule.queuedWork)))) {
      leaving = false;
      return;
    }
    // What was opened for this profile is not for the next
    opened.forget();
    if (!dev) {
      relaunch('choose');
      return;
    }
    // Under `make desktop-dev` the dev server ends with this process, so the window alone goes
    starting = true;
    shell = null;
    await running.stop();
    running.window.destroy();
    if (!(await open(null))) app.quit();
    leaving = false;
  };

  app
    .whenReady()
    .then(async () => {
      nativeTheme.themeSource = readAppearance(path.join(app.getPath('userData'), APPEARANCE_FILE));
      app.setAboutPanelOptions(aboutOptions(app.getVersion(), icons));
      if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(dockIconFile(repo));
      const gate = await termsGate();
      if (!gate) {
        app.quit();
        return;
      }
      void profiles.finishDeleting();
      const chosen = await open(profileToOpen(process.argv, profiles), () => {
        if (gate !== 'accepted') gate.close();
      });
      if (!chosen) app.quit();
    })
    .catch(cannotStart);

  app.on('before-quit', opened.forget);
  // macOS: a click on the Dock icon brings back a window that waits in the tray
  app.on('activate', () => raise(shell?.window));
  app.on('window-all-closed', () => {
    if (!starting) app.quit();
  });
  app.on(
    'will-quit',
    holdQuitUntilStopped(
      () => {
        const running = shell;
        return running && (() => running.stop());
      },
      () => app.quit(),
    ),
  );
}

main();
