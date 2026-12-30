// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Where the local sign-in stands. It holds flags only: the session token is in sessionStorage
 * (`utils/sessionToken.ts`), and a password or recovery code is passed through and never kept.
 */
import { create } from 'zustand';
import { setSessionHooks } from '@/api/client';
import {
  getLocalSettings,
  getLocalStatus,
  lockAccount,
  unlockAccount,
  type LocalSessionData,
} from '@/api/local';
import { apiErrorCode, apiErrorDetail } from '@/utils/apiError';
import { clearSessionToken, getSessionToken, setSessionToken } from '@/utils/sessionToken';
import { resetAppData } from './reset';

export type SessionPhase = 'loading' | 'failed' | 'refused' | 'setup' | 'locked' | 'open';

interface SessionState {
  phase: SessionPhase;
  /** Why the library could not be opened, in words (`phase` `failed`). */
  failure: string;
  passwordProtected: boolean;
  secretsInFile: boolean;
  /** Seconds the API's backoff had left when the app asked. */
  retryAfter: number;
  /** The idle timeout of the open session; null without a password. */
  idleMinutes: number | null;

  /** Ask the API where things stand and open, lock or set up accordingly. */
  start: () => Promise<void>;
  /** Take a session that setup, unlock or recovery returned. */
  enter: (session: LocalSessionData, passwordProtected: boolean) => void;
  /** Unlock with the password; the API's refusal is thrown to the screen. */
  unlock: (password: string) => Promise<void>;
  /** Lock now: show the lock screen, then end the session at the API. */
  lock: () => Promise<void>;
  /** What a settings change leaves the open session with. */
  applySettings: (settings: { password_protected: boolean; idle_minutes: number }) => void;
}

let starting: Promise<void> | null = null;
let renewing: Promise<boolean> | null = null;
/** The last lock on its way to the API: it ends every session, so no new one is made before it is done. */
let locking: Promise<void> | null = null;

/**
 * Asked again when an engine ended over it, for the next one keeps who is signed in, or when the shell had too much waiting
 * to take it. Anything else is an answer.
 */
async function endSession(token: string): Promise<void> {
  for (let tries = 0; tries < 5; tries += 1) {
    try {
      await lockAccount(token);
      return;
    } catch (err) {
      const code = apiErrorCode(err);
      if (code === 'busy') await new Promise((resolve) => setTimeout(resolve, 500));
      else if (code !== 'engine_restarted') return;
    }
  }
}

function lockLocally(): void {
  clearSessionToken();
  resetAppData();
  useSessionStore.setState({ phase: 'locked', passwordProtected: true });
}

async function signInSilently(): Promise<void> {
  const { data } = await unlockAccount();
  useSessionStore.getState().enter(data.session, false);
}

/** A new session for an account without a password, which needs no screen. */
function renewSilently(): Promise<boolean> {
  renewing ??= signInSilently()
    .then(() => true)
    .catch((err: unknown) => {
      // A password was set meanwhile: ask for it.
      if (apiErrorCode(err) === 'password_required') lockLocally();
      // The account is gone: start over.
      else if (apiErrorCode(err) === 'no_account') void useSessionStore.getState().start();
      return false;
    })
    .finally(() => {
      renewing = null;
    });
  return renewing;
}

/** An answer that went wrong is asked for again, at once and then after a moment, before anyone is told. */
const TRIES_MS = [0, 500, 1500];

/** Reads where things stand. Throws what the API answered when that is no answer to the question. */
async function readStatus(): Promise<void> {
  const set = useSessionStore.setState;
  const { data } = await getLocalStatus();
  set({
    passwordProtected: data.password_protected,
    secretsInFile: data.secrets_in_file,
    retryAfter: data.retry_after,
  });
  if (!data.exists) {
    clearSessionToken();
    resetAppData();
    set({ phase: 'setup' });
  } else if (getSessionToken()) {
    // A reload: the session is still here. A password-protected one has an idle timeout.
    if (data.password_protected) {
      const settings = await getLocalSettings();
      // The 401 handler may have locked while the settings were asked for.
      if (!getSessionToken()) return;
      set({ phase: 'open', idleMinutes: settings.data.idle_minutes });
    } else {
      set({ phase: 'open', idleMinutes: null });
    }
  } else if (!data.password_protected) {
    await signInSilently();
  } else {
    set({ phase: 'locked' });
  }
}

async function open(): Promise<void> {
  for (const [i, wait] of TRIES_MS.entries()) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      return await readStatus();
    } catch (err) {
      // A refusal by the launch gate, or the 401 handler, has already said what to show.
      if (useSessionStore.getState().phase !== 'loading') return;
      if (i < TRIES_MS.length - 1) continue;
      const failure =
        apiErrorDetail(err) ??
        'Something went wrong inside ImagePrep. Try again; if it keeps happening, quit ImagePrep and open it again.';
      useSessionStore.setState({ phase: 'failed', failure });
    }
  }
}

/** For a sign-in that isn't the store's (the recovery): resolves once a lock on its way is done. */
export const lockDone = (): Promise<void> => locking ?? Promise.resolve();

export const useSessionStore = create<SessionState>((set, get) => ({
  phase: 'loading',
  failure: '',
  passwordProtected: false,
  secretsInFile: false,
  retryAfter: 0,
  idleMinutes: null,

  start: () => {
    if (!starting) {
      set({ phase: 'loading' });
      starting = open().finally(() => {
        starting = null;
      });
    }
    return starting;
  },

  enter: (session, passwordProtected) => {
    setSessionToken(session.token);
    set({ phase: 'open', passwordProtected, idleMinutes: session.idle_minutes, retryAfter: 0 });
  },

  unlock: async (password) => {
    await locking;
    const { data } = await unlockAccount(password);
    get().enter(data.session, true);
  },

  lock: async () => {
    const token = getSessionToken();
    // The screen first: the request waits for as long as there is no engine, and the person may have left
    lockLocally();
    if (!token) return;
    const ending = endSession(token).finally(() => {
      if (locking === ending) locking = null;
    });
    locking = ending;
    await ending;
  },

  applySettings: ({ password_protected, idle_minutes }) =>
    set({
      passwordProtected: password_protected,
      idleMinutes: password_protected ? idle_minutes : null,
    }),
}));

setSessionHooks({
  expired: () => {
    if (!useSessionStore.getState().passwordProtected) return renewSilently();
    lockLocally();
    return Promise.resolve(false);
  },
  refused: () => useSessionStore.setState({ phase: 'refused' }),
});
