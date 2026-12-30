// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Shows the picker and resolves with the profile to open, or null when its window is closed. Electron glue, as safe as
 * the Terms window and for the same reasons (`static-window.ts`). It runs before any engine does.
 */
import { dialog, nativeTheme, type BrowserWindow } from 'electron';
import { PICKER_TITLE, profileAction, profilesPage } from './profiles-page';
import type { ProfileProblem, Profiles } from './profiles';
import { showStatic } from './static-window';
import type { SwitchDialogs } from './switch-profile';

export interface PickerDialogs {
  /** `gone`: its folder isn't there, so only the entry goes. */
  confirmDelete(name: string, gone: boolean): Promise<boolean>;
}

export interface ProfileWindow {
  answer: Promise<string | null>;
  close(): void;
}

export function showProfiles(
  profiles: Profiles,
  options: { icon?: string; dialogs?: PickerDialogs } = {},
): ProfileWindow {
  let choose: (id: string | null) => void = () => {};
  const answer = new Promise<string | null>((resolve) => (choose = resolve));
  let asking = false;

  const act = async (url: string): Promise<void> => {
    const action = profileAction(url);
    if (!action || asking) return;
    let problem: ProfileProblem | null = null;
    switch (action.kind) {
      case 'open':
        if (profiles.dataDir(action.id)) return choose(action.id);
        problem = 'unknown';
        break;
      case 'create': {
        const made = profiles.create(action.name);
        if ('id' in made) return choose(made.id);
        problem = made.problem;
        break;
      }
      case 'rename':
        problem = profiles.rename(action.id, action.name);
        break;
      case 'delete': {
        const listed = profiles.list().profiles.find((profile) => profile.id === action.id);
        if (!listed) {
          problem = 'unknown';
          break;
        }
        asking = true;
        try {
          if (!(await dialogs.confirmDelete(listed.name, listed.missing))) return;
        } finally {
          asking = false;
        }
        problem = profiles.remove(action.id);
        break;
      }
    }
    shown.show(profilesPage(profiles.list(), problem));
  };

  const shown = showStatic({
    partition: 'imageprep-profiles',
    title: PICKER_TITLE,
    width: 520,
    height: 600,
    icon: options.icon,
    // Chromium's own page color (`Canvas`), which the picker's page is drawn on
    background: nativeTheme.shouldUseDarkColors ? '#121212' : '#ffffff',
    html: profilesPage(profiles.list()),
    onNavigate: (url) => void act(url),
    onClosed: () => choose(null),
  });
  const dialogs: PickerDialogs = options.dialogs ?? {
    async confirmDelete(name, gone) {
      const reply = await dialog.showMessageBox(shown.window, {
        type: 'warning',
        title: 'Delete a profile',
        message: `Delete “${name}”?`,
        detail: gone
          ? 'Its folder is missing, so only its name goes from the list. No file is deleted.'
          : 'Its library, settings and backups are removed from this computer for good. The files you imported stay where they were.',
        buttons: ['Cancel', 'Delete'],
        defaultId: 0,
        cancelId: 0,
      });
      return reply.response === 1;
    },
  };
  return { answer, close: shown.close };
}

export function askToSwitch(
  { window }: { window: BrowserWindow },
  queuedWork = 'jobs',
): SwitchDialogs {
  return {
    async busy() {
      await dialog.showMessageBox(window, {
        type: 'info',
        title: 'Switch profile',
        message: 'ImagePrep is still working',
        detail:
          'An import, export, download or restore is running. Switch when it has finished, or cancel it first.',
        buttons: ['OK'],
      });
    },
    async leaveJobs() {
      const answer = await dialog.showMessageBox(window, {
        type: 'question',
        title: 'Switch profile',
        message: 'Leave this profile while work is queued?',
        detail: `Its ${queuedWork} stop now, and go on when you open this profile again.`,
        buttons: ['Cancel', 'Switch'],
        defaultId: 0,
        cancelId: 0,
      });
      return answer.response === 1;
    },
  };
}
