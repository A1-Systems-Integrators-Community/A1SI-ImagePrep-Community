// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The local account and its sessions. One database is one profile: one account
// (`slot` 1), its user and one organization with an owner membership. The password is a privacy screen, not
// encryption. Passwords, recovery codes and tokens are never logged and never kept after the call that used them.
import { randomBytes } from 'node:crypto';
import { HttpError, trimSpace, refusal, systemClock, type Clock } from '@imageprep/contract';
import {
  fromDbDate,
  toApiDate,
  toDbDate,
  toIsoformat,
  tx,
  type Db,
  type AccountsLocalaccountTable,
  type AccountsLocalsessionTable,
  type Selectable,
} from '@imageprep/db';
import { unusablePassword, type PasswordHasher } from './hasher.js';
import {
  newRecoveryCode,
  newSessionToken,
  normalizeRecoveryCode,
  passwordProblems,
  tokenDigest,
} from './secrets.js';

export const SESSION_LIFETIME_MS = 12 * 60 * 60 * 1000;
/** How much longer than that a session may seem to have left, for a clock that was put back a little. */
export const CLOCK_SLACK_MS = 60 * 60 * 1000;
export const IDLE_MINUTES_MIN = 1;
export const IDLE_MINUTES_MAX = 240;
// The fifth failure in a row waits BACKOFF_BASE seconds, and each one after it twice as long, up to BACKOFF_MAX.
export const BACKOFF_FROM = 5;
export const BACKOFF_BASE = 5;
export const BACKOFF_MAX = 300;
export const DEFAULT_NAME = 'My library';

type Account = Selectable<AccountsLocalaccountTable>;
type Session = Selectable<AccountsLocalsessionTable>;

export interface SessionPayload {
  expires_at: string;
  idle_minutes: number | null;
  token?: string;
}

/** Who is signed in: the user and the session that proved it. */
export interface Principal {
  userId: number;
  accountId: number;
  sessionId: number;
  generation: number;
}

export interface Membership {
  id: number;
  organization: { id: number; name: string; slug: string };
  role: string;
  joined_at: string;
}

export interface Profile {
  id: number;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  date_joined: string;
  memberships: Membership[];
}

export interface AuthDeps {
  db: Db;
  hasher: PasswordHasher;
  clock?: Clock;
  secretsInFile?: boolean;
}

const sessionExpired = () =>
  new HttpError(
    401,
    'session_expired',
    'Your session has ended. Unlock again.',
    {},
    { 'WWW-Authenticate': 'Bearer' },
  );

export const delaySeconds = (failures: number): number =>
  Math.min(BACKOFF_MAX, BACKOFF_BASE * 2 ** Math.min(failures - BACKOFF_FROM, 16));

// The ASCII characters that separate words: JavaScript's `\s` lacks U+001C to U+001F.
const SPACE_CHARS = '\\t\\n\\v\\f\\r\\x1c-\\x1f ';
const NOT_SLUG = new RegExp(`[^\\w${SPACE_CHARS}-]`, 'g');
const SLUG_BREAKS = new RegExp(`[-${SPACE_CHARS}]+`, 'g');

/** ASCII only, lower case, words joined by hyphens. */
export function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[^\p{ASCII}]/gu, '')
    .toLowerCase()
    .replace(NOT_SLUG, '')
    .replace(SLUG_BREAKS, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
}

export function createAuth({ db, hasher, clock = systemClock, secretsInFile = false }: AuthDeps) {
  const nowText = () => toDbDate(clock.now());
  const nowMs = () => clock.now().getTime();

  async function account(conn: Pick<Db, 'selectFrom'> = db) {
    const row = await conn.selectFrom('accounts_localaccount').selectAll().executeTakeFirst();
    return row;
  }

  const requireAccount = async (conn: Pick<Db, 'selectFrom'> = db) => {
    const row = await account(conn);
    if (!row) throw refusal(409, 'no_account', 'Set up the account first.');
    return row;
  };

  const idleMinutes = (a: Pick<Account, 'password_protected' | 'idle_minutes'>) =>
    a.password_protected ? a.idle_minutes : null;

  function retryAfter(a: Pick<Account, 'locked_until'>, at = nowMs()): number {
    if (!a.locked_until) return 0;
    const wait = Math.max(0, Math.ceil((fromDbDate(a.locked_until).getTime() - at) / 1000));
    // Longer than any wait there is: it was set while the clock was ahead, and would keep the owner out until then,
    // recovery code included. It is over; the count stands, so the next failure waits by this clock again.
    return wait > BACKOFF_MAX ? 0 : wait;
  }

  function checkNewPassword(password: string): void {
    const problems = passwordProblems(password);
    if (problems.length > 0) {
      throw refusal(400, 'weak_password', problems.join(' '), { errors: problems });
    }
  }

  /** What `reserveAttempt` changed, so `releaseAttempt` can undo exactly that. */
  interface Reservation {
    accountId: number;
    lockedUntilBefore: string | null;
    lockedUntilSet: string | null;
  }

  /** Counts the attempt as a failure before it is checked, under the write lock, so requests sent together cannot all
   *  be checked before any is counted. `succeeded` takes it back; `releaseAttempt` returns it when the hasher refused
   *  rather than answered. */
  async function reserveAttempt(accountId: number): Promise<Reservation> {
    const result = await tx(db, async (trx) => {
      const a = await trx
        .selectFrom('accounts_localaccount')
        .selectAll()
        .where('id', '=', accountId)
        .executeTakeFirstOrThrow();
      const at = nowMs();
      const remaining = retryAfter(a, at);
      if (remaining) return remaining;
      const failed = a.failed_attempts + 1;
      const lockedUntil =
        failed >= BACKOFF_FROM
          ? toDbDate(new Date(at + delaySeconds(failed) * 1000))
          : a.locked_until;
      await trx
        .updateTable('accounts_localaccount')
        .set({ failed_attempts: failed, locked_until: lockedUntil })
        .where('id', '=', accountId)
        .execute();
      return { accountId, lockedUntilBefore: a.locked_until, lockedUntilSet: lockedUntil };
    });
    if (typeof result === 'number') throw tooManyAttempts(result);
    return result;
  }

  /**
   * Gives back an attempt the hasher never judged: a 503 from its queue, a timeout, a worker that died or was closed.
   * No answer about the secret came back, so nothing was learned and nothing is counted. One failure is
   * taken off (never below zero); the wait goes back to what it was only if nothing has moved it since, so a
   * concurrent attempt's own wait stands. If this write fails, the attempt stays counted: the safe side.
   */
  async function releaseAttempt(r: Reservation): Promise<void> {
    await tx(db, async (trx) => {
      const a = await trx
        .selectFrom('accounts_localaccount')
        .select(['failed_attempts', 'locked_until'])
        .where('id', '=', r.accountId)
        .executeTakeFirst();
      if (!a) return;
      await trx
        .updateTable('accounts_localaccount')
        .set({
          failed_attempts: Math.max(0, a.failed_attempts - 1),
          locked_until: a.locked_until === r.lockedUntilSet ? r.lockedUntilBefore : a.locked_until,
        })
        .where('id', '=', r.accountId)
        .execute();
    });
  }

  /** The hasher's verdict on a reserved attempt; when it throws instead of answering, the attempt is released. */
  async function judged(r: Reservation, hash: string, secret: string): Promise<boolean> {
    try {
      return await hasher.verify(hash, secret);
    } catch (error) {
      await releaseAttempt(r).catch(() => undefined);
      throw error;
    }
  }

  const tooManyAttempts = (wait: number) =>
    refusal(
      429,
      'too_many_attempts',
      'Too many attempts. Wait, then try again.',
      { retry_after: wait },
      {
        'Retry-After': String(wait),
      },
    );

  const succeeded = (accountId: number) =>
    db
      .updateTable('accounts_localaccount')
      .set({ failed_attempts: 0, locked_until: null })
      .where('id', '=', accountId)
      .execute();

  async function passwordMatches(a: Account, password: string): Promise<boolean> {
    const reservation = await reserveAttempt(a.id);
    const user = await db
      .selectFrom('auth_user')
      .select('password')
      .where('id', '=', a.user_id)
      .executeTakeFirstOrThrow();
    if (await judged(reservation, user.password, password)) {
      await succeeded(a.id);
      return true;
    }
    return false;
  }

  async function recoveryCodeMatches(a: Account, code: string): Promise<boolean> {
    const reservation = await reserveAttempt(a.id);
    if (
      a.recovery_hash &&
      (await judged(reservation, a.recovery_hash, normalizeRecoveryCode(code)))
    ) {
      await succeeded(a.id);
      return true;
    }
    return false;
  }

  const sessionPayload = (
    s: Pick<Session, 'expires_at'>,
    a: Pick<Account, 'password_protected' | 'idle_minutes'>,
    token?: string,
  ): SessionPayload => ({
    expires_at: toIsoformat(s.expires_at),
    idle_minutes: idleMinutes(a),
    ...(token === undefined ? {} : { token }),
  });

  async function newSession(
    conn: Db,
    a: Pick<Account, 'id' | 'password_protected' | 'idle_minutes'>,
  ): Promise<SessionPayload> {
    const at = clock.now();
    const token = newSessionToken();
    await conn
      .deleteFrom('accounts_localsession')
      .where('account_id', '=', a.id)
      .where('expires_at', '<=', toDbDate(at))
      .execute();
    const row = {
      account_id: a.id,
      token_sha256: tokenDigest(token),
      created_at: toDbDate(at),
      last_activity: toDbDate(at),
      expires_at: toDbDate(new Date(at.getTime() + SESSION_LIFETIME_MS)),
    };
    await conn.insertInto('accounts_localsession').values(row).execute();
    return sessionPayload(row, a, token);
  }

  /** Ends every session but `keep` and raises the generation, which kills every signed file link. */
  async function endSessions(conn: Db, accountId: number, keep?: number): Promise<void> {
    let q = conn.deleteFrom('accounts_localsession').where('account_id', '=', accountId);
    if (keep !== undefined) q = q.where('id', '!=', keep);
    await q.execute();
    // Always inside a write transaction (BEGIN IMMEDIATE), so reading and writing the counter cannot interleave.
    const current = await conn
      .selectFrom('accounts_localaccount')
      .select('generation')
      .where('id', '=', accountId)
      .executeTakeFirstOrThrow();
    await conn
      .updateTable('accounts_localaccount')
      .set({ generation: current.generation + 1 })
      .where('id', '=', accountId)
      .execute();
  }

  async function requireCurrentPassword(a: Account, password: string): Promise<void> {
    if (!a.password_protected) return;
    if (!password) throw refusal(400, 'password_required', 'Enter your current password.');
    if (!(await passwordMatches(a, password)))
      throw refusal(400, 'wrong_password', "That password isn't right.");
  }

  async function uniqueSlug(conn: Db, name: string): Promise<string> {
    const base = slugify(name);
    let slug = base;
    for (
      let counter = 1;
      await conn
        .selectFrom('accounts_organization')
        .select('id')
        .where('slug', '=', slug)
        .executeTakeFirst();
      counter++
    ) {
      slug = `${base}-${counter}`;
    }
    return slug;
  }

  const accountOf = async (p: Principal) =>
    db
      .selectFrom('accounts_localaccount')
      .selectAll()
      .where('id', '=', p.accountId)
      .executeTakeFirstOrThrow();

  return {
    clock,
    checkNewPassword,
    retryAfter: (a: Pick<Account, 'locked_until'>) => retryAfter(a),

    async status() {
      const a = await account();
      return {
        exists: a !== undefined,
        password_protected: Boolean(a?.password_protected),
        retry_after: a ? retryAfter(a) : 0,
        secrets_in_file: secretsInFile,
      };
    },

    /** Creates the profile's one account, its user and its organization. */
    async setup(input: { passwordProtected: boolean; password: string; name: string }) {
      if (input.passwordProtected !== Boolean(input.password)) {
        throw refusal(
          400,
          input.passwordProtected ? 'password_required' : 'password_not_expected',
          'Send a password with password_protected true, and none with it false.',
        );
      }
      const exists = () => refusal(409, 'account_exists', 'The account is already set up.');
      if (await account()) throw exists();
      let code: string | null = null;
      let passwordHash = unusablePassword();
      let recoveryHash = '';
      if (input.passwordProtected) {
        checkNewPassword(input.password);
        code = newRecoveryCode();
        passwordHash = await hasher.hash(input.password);
        recoveryHash = await hasher.hash(normalizeRecoveryCode(code));
      }
      const name = trimSpace(input.name) || DEFAULT_NAME;
      const session = await tx(db, async (trx) => {
        if (await account(trx)) throw exists();
        const at = nowText();
        const user = await trx
          .insertInto('auth_user')
          .values({
            password: passwordHash,
            last_login: null,
            is_superuser: 0,
            username: `local-${randomBytes(8).toString('hex')}`,
            last_name: '',
            email: '',
            is_staff: 0,
            is_active: 1,
            date_joined: at,
            first_name: [...name].slice(0, 150).join(''),
          })
          .executeTakeFirstOrThrow();
        const userId = Number(user.insertId);
        const org = await trx
          .insertInto('accounts_organization')
          .values({ name, slug: await uniqueSlug(trx, name), is_active: 1, created_at: at })
          .executeTakeFirstOrThrow();
        await trx
          .insertInto('accounts_organizationmembership')
          .values({
            role: 'owner',
            joined_at: at,
            organization_id: Number(org.insertId),
            user_id: userId,
          })
          .execute();
        const created = await trx
          .insertInto('accounts_localaccount')
          .values({
            slot: 1,
            password_protected: input.passwordProtected ? 1 : 0,
            recovery_hash: recoveryHash,
            failed_attempts: 0,
            locked_until: null,
            idle_minutes: 15,
            generation: 1,
            created_at: at,
            user_id: userId,
          })
          .executeTakeFirstOrThrow();
        return newSession(trx, {
          id: Number(created.insertId),
          password_protected: input.passwordProtected ? 1 : 0,
          idle_minutes: 15,
        });
      });
      return { session, recovery_code: code };
    },

    async unlock(password: string) {
      const a = await requireAccount();
      if (a.password_protected) {
        if (!password) throw refusal(400, 'password_required', 'Enter your password.');
        if (!(await passwordMatches(a, password)))
          throw refusal(400, 'wrong_password', "That password isn't right.");
      }
      return { session: await tx(db, (trx) => newSession(trx, a)) };
    },

    async recover(recoveryCode: string, newPassword: string) {
      const a = await requireAccount();
      if (!a.password_protected)
        throw refusal(400, 'not_protected', 'This account has no password.');
      checkNewPassword(newPassword); // before the code is spent
      if (!(await recoveryCodeMatches(a, recoveryCode))) {
        throw refusal(400, 'wrong_recovery_code', "That recovery code isn't right.");
      }
      const code = newRecoveryCode();
      const [passwordHash, recoveryHash] = await Promise.all([
        hasher.hash(newPassword),
        hasher.hash(normalizeRecoveryCode(code)),
      ]);
      const session = await tx(db, async (trx) => {
        await trx
          .updateTable('auth_user')
          .set({ password: passwordHash })
          .where('id', '=', a.user_id)
          .execute();
        await trx
          .updateTable('accounts_localaccount')
          .set({ recovery_hash: recoveryHash })
          .where('id', '=', a.id)
          .execute();
        await endSessions(trx, a.id);
        return newSession(trx, a);
      });
      return { session, recovery_code: code };
    },

    /** Resolves a `Authorization` header to the signed-in principal; null when it is not a Bearer header. */
    async authenticate(authorization: string | undefined): Promise<Principal | null> {
      if (!authorization?.startsWith('Bearer ')) return null;
      const row = await db
        .selectFrom('accounts_localsession as s')
        .innerJoin('accounts_localaccount as a', 'a.id', 's.account_id')
        .innerJoin('auth_user as u', 'u.id', 'a.user_id')
        .select([
          's.id as session_id',
          's.expires_at',
          's.last_activity',
          'a.id as account_id',
          'a.password_protected',
          'a.idle_minutes',
          'a.generation',
          'u.id as user_id',
          'u.is_active',
        ])
        .where('s.token_sha256', '=', tokenDigest(authorization.slice(7)))
        .executeTakeFirst();
      if (!row || !row.is_active) throw sessionExpired();
      const at = nowMs();
      const idle = idleMinutes(row);
      const left = fromDbDate(row.expires_at).getTime() - at;
      if (
        left <= 0 ||
        // made while the clock was ahead: it would outlive its 12 hours, and never count as idle
        left > SESSION_LIFETIME_MS + CLOCK_SLACK_MS ||
        (idle !== null && at - fromDbDate(row.last_activity).getTime() >= idle * 60_000)
      ) {
        throw sessionExpired();
      }
      return {
        userId: row.user_id,
        accountId: row.account_id,
        sessionId: row.session_id,
        generation: row.generation,
      };
    },

    async lock(p: Principal): Promise<void> {
      await tx(db, (trx) => endSessions(trx, p.accountId));
    },

    /** The app saw real input: move the idle timeout. The only thing that does. */
    async activity(p: Principal): Promise<void> {
      await db
        .updateTable('accounts_localsession')
        .set({ last_activity: nowText() })
        .where('id', '=', p.sessionId)
        .execute();
    },

    async changePassword(
      p: Principal,
      input: { currentPassword: string; newPassword: string | null },
    ) {
      if (input.newPassword !== null) checkNewPassword(input.newPassword);
      const a = await accountOf(p);
      await requireCurrentPassword(a, input.currentPassword);
      let code: string | null = null;
      let passwordHash = unusablePassword();
      let recoveryHash = '';
      if (input.newPassword !== null) {
        passwordHash = await hasher.hash(input.newPassword);
        if (a.password_protected) recoveryHash = a.recovery_hash;
        else {
          code = newRecoveryCode();
          recoveryHash = await hasher.hash(normalizeRecoveryCode(code));
        }
      }
      const protectedNow = input.newPassword !== null;
      await tx(db, async (trx) => {
        await trx
          .updateTable('auth_user')
          .set({ password: passwordHash })
          .where('id', '=', a.user_id)
          .execute();
        await trx
          .updateTable('accounts_localaccount')
          .set({ password_protected: protectedNow ? 1 : 0, recovery_hash: recoveryHash })
          .where('id', '=', a.id)
          .execute();
        if (protectedNow && !a.password_protected) {
          await trx
            .updateTable('accounts_localsession')
            .set({ last_activity: nowText() })
            .where('id', '=', p.sessionId)
            .execute();
        }
        await endSessions(trx, a.id, p.sessionId);
      });
      return { password_protected: protectedNow, recovery_code: code };
    },

    async replaceRecoveryCode(p: Principal, currentPassword: string) {
      const a = await accountOf(p);
      if (!a.password_protected)
        throw refusal(400, 'not_protected', 'This account has no password.');
      await requireCurrentPassword(a, currentPassword);
      const code = newRecoveryCode();
      const hash = await hasher.hash(normalizeRecoveryCode(code));
      await db
        .updateTable('accounts_localaccount')
        .set({ recovery_hash: hash })
        .where('id', '=', a.id)
        .execute();
      return { recovery_code: code };
    },

    async settings(p: Principal) {
      const a = await accountOf(p);
      return { password_protected: Boolean(a.password_protected), idle_minutes: a.idle_minutes };
    },

    async setSettings(p: Principal, input: { currentPassword: string; idleMinutes: number }) {
      const a = await accountOf(p);
      await requireCurrentPassword(a, input.currentPassword);
      await db
        .updateTable('accounts_localaccount')
        .set({ idle_minutes: input.idleMinutes })
        .where('id', '=', a.id)
        .execute();
      return { password_protected: Boolean(a.password_protected), idle_minutes: input.idleMinutes };
    },

    /**
     * Development only (the caller refuses anything else): resets the local account. The account and its
     * sessions are deleted and its user is deactivated; the organization and the library rows stay, out of reach.
     * False when there was no account.
     */
    async resetLocalAccount(): Promise<boolean> {
      return tx(db, async (trx) => {
        const a = await account(trx);
        if (!a) return false;
        await trx.deleteFrom('accounts_localsession').where('account_id', '=', a.id).execute();
        await trx.deleteFrom('accounts_localaccount').where('id', '=', a.id).execute();
        await trx
          .updateTable('auth_user')
          .set({ is_active: 0, password: unusablePassword() })
          .where('id', '=', a.user_id)
          .execute();
        return true;
      });
    },

    /** At a desktop start: whatever the last run left signed in is signed out. */
    async endAllSessions(): Promise<void> {
      const a = await account();
      if (a) await tx(db, (trx) => endSessions(trx, a.id));
    },

    /** The session generation signed file links carry (`?sig=`). */
    async generation(): Promise<number> {
      return (await account())?.generation ?? 0;
    },

    async profile(userId: number): Promise<Profile> {
      const user = await db
        .selectFrom('auth_user')
        .selectAll()
        .where('id', '=', userId)
        .executeTakeFirstOrThrow();
      const rows = await db
        .selectFrom('accounts_organizationmembership as m')
        .innerJoin('accounts_organization as o', 'o.id', 'm.organization_id')
        .select(['m.id', 'm.role', 'm.joined_at', 'o.id as org_id', 'o.name', 'o.slug'])
        .where('m.user_id', '=', userId)
        .where('o.is_active', '=', 1)
        .orderBy('m.joined_at')
        .orderBy('m.id')
        .execute();
      return {
        id: user.id,
        username: user.username,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        date_joined: toApiDate(user.date_joined),
        memberships: rows.map((r: (typeof rows)[number]) => ({
          id: r.id,
          organization: { id: r.org_id, name: r.name, slug: r.slug },
          role: r.role,
          joined_at: toIsoformat(r.joined_at),
        })),
      };
    },

    async patchProfile(
      userId: number,
      patch: { first_name?: string; last_name?: string },
    ): Promise<Profile> {
      if (Object.keys(patch).length > 0) {
        await db.updateTable('auth_user').set(patch).where('id', '=', userId).execute();
      }
      return this.profile(userId);
    },

    /** The one place `X-Organization-Id` is resolved: an active organization the user is a member of, else null. */
    async resolveOrg(userId: number, header: string | undefined) {
      if (!header || !/^\s*[+-]?\d+\s*$/.test(header)) return null;
      const orgId = Number(header.trim());
      const row = await db
        .selectFrom('accounts_organizationmembership as m')
        .innerJoin('accounts_organization as o', 'o.id', 'm.organization_id')
        .select(['o.id', 'o.name', 'o.slug', 'm.role'])
        .where('o.id', '=', orgId)
        .where('o.is_active', '=', 1)
        .where('m.user_id', '=', userId)
        .executeTakeFirst();
      return row
        ? {
            id: row.id,
            name: row.name,
            slug: row.slug,
            role: row.role as 'owner' | 'admin' | 'member',
          }
        : null;
    },
  };
}

export type Auth = ReturnType<typeof createAuth>;
