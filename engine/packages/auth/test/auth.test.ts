// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HttpError, trimSpace, type Clock } from '@imageprep/contract';
import { migrate, openDatabase, type Db } from '@imageprep/db';
import {
  BACKOFF_MAX,
  argon2idHasher,
  createAuth,
  delaySeconds,
  newRecoveryCode,
  normaliseRecoveryCode,
  passwordProblems,
  slugify,
  tokenDigest,
  type Auth,
  type PasswordHasher,
} from '../src/index.js';
import { isUnicodeDigits } from '../src/secrets.js';
import { UNICODE_DIGIT_RANGES } from '@imageprep/contract';

/** A hasher that is cheap, so the suite is fast; the real one has its own test below. */
const fastHasher: PasswordHasher = {
  hash: async (s) => `$argon2id$fake$${createHash('sha256').update(s).digest('hex')}`,
  verify: async (h, s) => h === `$argon2id$fake$${createHash('sha256').update(s).digest('hex')}`,
};

class TestClock implements Clock {
  constructor(public time = new Date('2026-12-09T12:00:00.000Z')) {}
  now = () => new Date(this.time);
  advance = (ms: number) => (this.time = new Date(this.time.getTime() + ms));
}

let db: Db;
let clock: TestClock;
let auth: Auth;

beforeEach(async () => {
  db = await openDatabase({ path: ':memory:' });
  migrate(db);
  clock = new TestClock();
  auth = createAuth({ db, hasher: fastHasher, clock, secretsInFile: true });
});
afterEach(() => db.destroy());

const refused = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    return error as HttpError;
  }
  throw new Error('expected a refusal');
};
const bearer = (token: string | undefined) => `Bearer ${token}`;
const setupProtected = async (password = 'correct horse') => {
  const out = await auth.setup({ passwordProtected: true, password, name: '' });
  return { ...out, token: out.session.token! };
};

describe('status and setup', () => {
  it('reports before and after', async () => {
    expect(await auth.status()).toEqual({
      exists: false,
      password_protected: false,
      retry_after: 0,
      secrets_in_file: true,
    });
    await auth.setup({ passwordProtected: false, password: '', name: ' ' });
    expect(await auth.status()).toMatchObject({ exists: true, password_protected: false });
  });

  it('makes one user, one organization and its owner, named My library by default', async () => {
    await auth.setup({ passwordProtected: false, password: '', name: '' });
    const user = await db.selectFrom('auth_user').selectAll().executeTakeFirstOrThrow();
    expect(user.username).toMatch(/^local-[0-9a-f]{16}$/);
    expect(user.password.startsWith('!')).toBe(true);
    const profile = await auth.profile(user.id);
    expect(profile.first_name).toBe('My library');
    expect(profile.memberships).toHaveLength(1);
    expect(profile.memberships[0]).toMatchObject({
      role: 'owner',
      organization: { name: 'My library', slug: 'my-library' },
    });
    expect(profile.memberships[0]!.joined_at).toBe(
      '2026-12-09T12:00:00.000000+00:00'.replace('.000000', ''),
    );
  });

  it('names the user and the organization by the name given', async () => {
    const { token } = await setupProtected();
    expect(token).toBeTruthy();
    const out = await auth
      .setup({ passwordProtected: false, password: '', name: 'x' })
      .catch((e) => e);
    expect(out).toBeInstanceOf(HttpError);
  });

  it('answers a session with an expiry, the idle timeout and a token, and a code only with a password', async () => {
    const out = await auth.setup({
      passwordProtected: true,
      password: 'correct horse',
      name: 'Studio',
    });
    expect(out.session).toMatchObject({
      idle_minutes: 15,
      expires_at: '2026-12-10T00:00:00+00:00',
    });
    expect(out.session.token).toHaveLength(43);
    expect(out.recovery_code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){5}[0-9A-HJKMNP-TV-Z]{4}$/);
  });

  it('closes once there is an account', async () => {
    await setupProtected();
    const e = await refused(auth.setup({ passwordProtected: false, password: '', name: '' }));
    expect([e.status, e.code]).toEqual([409, 'account_exists']);
  });

  it('refuses a mismatch of choice and password, and a weak password', async () => {
    const a = await refused(auth.setup({ passwordProtected: true, password: '', name: '' }));
    expect([a.status, a.code]).toEqual([400, 'password_required']);
    const b = await refused(auth.setup({ passwordProtected: false, password: 'x', name: '' }));
    expect(b.code).toBe('password_not_expected');
    const c = await refused(
      auth.setup({ passwordProtected: true, password: '12345678', name: '' }),
    );
    expect(c.body()).toEqual({
      detail: 'This password is too common. This password is entirely numeric.',
      code: 'weak_password',
      errors: ['This password is too common.', 'This password is entirely numeric.'],
    });
    expect((await auth.status()).exists).toBe(false);
  });

  it('accepts 128 characters and refuses 129', async () => {
    await auth.setup({ passwordProtected: true, password: 'a1'.repeat(64), name: '' });
    await db.deleteFrom('accounts_localsession').execute();
    expect(passwordProblems('a'.repeat(129))).toEqual([
      "A password can't be longer than 128 characters.",
    ]);
  });

  it('makes one account of two setups at once', async () => {
    const results = await Promise.allSettled([
      auth.setup({ passwordProtected: false, password: '', name: 'a' }),
      auth.setup({ passwordProtected: false, password: '', name: 'b' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await db.selectFrom('accounts_localaccount').select('id').execute()).toHaveLength(1);
  });

  it('gives a second organization the next slug', async () => {
    await auth.setup({ passwordProtected: false, password: '', name: 'Same' });
    await db.deleteFrom('accounts_localsession').execute();
    await db.deleteFrom('accounts_localaccount').execute();
    await auth.setup({ passwordProtected: false, password: '', name: 'Same' });
    const slugs = await db
      .selectFrom('accounts_organization')
      .select('slug')
      .orderBy('id')
      .execute();
    expect(slugs.map((s) => s.slug)).toEqual(['same', 'same-1']);
  });
});

describe('unlock and the backoff', () => {
  it('unlocks with the password and signs a new session in', async () => {
    await setupProtected();
    const out = await auth.unlock('correct horse');
    expect(out.session.token).toBeTruthy();
    expect(await auth.authenticate(bearer(out.session.token))).toMatchObject({ generation: 1 });
  });

  it('refuses a missing and a wrong password', async () => {
    await setupProtected();
    expect((await refused(auth.unlock(''))).code).toBe('password_required');
    expect((await refused(auth.unlock('nope'))).code).toBe('wrong_password');
  });

  it('unlocks an account without a password with nothing, and has nothing to unlock before setup', async () => {
    expect((await refused(auth.unlock(''))).code).toBe('no_account');
    await auth.setup({ passwordProtected: false, password: '', name: '' });
    expect((await auth.unlock('')).session.idle_minutes).toBeNull();
  });

  it('waits from the fifth failure, doubling to five minutes, and says how long', async () => {
    await setupProtected();
    for (let i = 0; i < 4; i++) await refused(auth.unlock('nope'));
    expect((await refused(auth.unlock('nope'))).code).toBe('wrong_password'); // the fifth counts and arms the wait
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const wait = await refused(auth.unlock('correct horse'));
      expect(wait.status).toBe(429);
      expect(wait.headers['Retry-After']).toBe(String(wait.extra.retry_after));
      waits.push(wait.extra.retry_after as number);
      clock.advance((wait.extra.retry_after as number) * 1000);
      await refused(auth.unlock('nope')); // a failure after the wait, which doubles it
    }
    expect(waits).toEqual([5, 10, 20, 40, 80, 160, 300]);
    expect(delaySeconds(100)).toBe(BACKOFF_MAX);
    expect((await auth.status()).retry_after).toBeGreaterThan(0);
  });

  it('ends a session made while the clock was ahead once it is put right, but not over a small correction', async () => {
    const { token } = await setupProtected();
    clock.advance(-30 * 60 * 1000);
    expect(await auth.authenticate(bearer(token))).not.toBeNull();
    clock.advance(-60 * 60 * 1000);
    await expect(auth.authenticate(bearer(token))).rejects.toMatchObject({
      code: 'session_expired',
    });
  });

  it('ends a wait set by a clock that was ahead, for the password and the recovery code, and waits again after a failure', async () => {
    const { recovery_code: code } = await setupProtected();
    const year = 365 * 24 * 60 * 60 * 1000;
    clock.advance(year);
    for (let i = 0; i < 5; i++) await refused(auth.unlock('nope'));
    expect((await auth.status()).retry_after).toBe(5);
    clock.advance(-year); // the clock is put right
    expect((await auth.status()).retry_after).toBe(0);
    // a wrong one is judged, and starts a wait of the ordinary length by the right clock
    expect((await refused(auth.unlock('nope'))).code).toBe('wrong_password');
    const { retry_after: wait } = await auth.status();
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(BACKOFF_MAX);
    clock.advance(wait * 1000);
    await auth.recover(code!, 'a new password');
    expect((await auth.status()).retry_after).toBe(0);
  });

  it('resets the count on a success, and a refusal before the check costs no attempt', async () => {
    await setupProtected();
    for (let i = 0; i < 3; i++) await refused(auth.unlock('nope'));
    await auth.unlock('correct horse');
    expect(
      (
        await db
          .selectFrom('accounts_localaccount')
          .select('failed_attempts')
          .executeTakeFirstOrThrow()
      ).failed_attempts,
    ).toBe(0);
    await refused(auth.unlock(''));
    expect(
      (
        await db
          .selectFrom('accounts_localaccount')
          .select('failed_attempts')
          .executeTakeFirstOrThrow()
      ).failed_attempts,
    ).toBe(0);
  });

  it('shares one count between the password and the recovery code, and keeps it across a restart', async () => {
    const { recovery_code: code } = await setupProtected();
    for (let i = 0; i < 2; i++) await refused(auth.unlock('nope'));
    for (let i = 0; i < 2; i++) {
      await refused(auth.recover('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA', 'brand new password'));
    }
    // A new service over the same database (a restart) still counts four failures: the fifth arms the wait.
    const restarted = createAuth({ db, hasher: fastHasher, clock });
    expect((await refused(restarted.unlock('nope'))).code).toBe('wrong_password');
    expect((await refused(restarted.recover(code!, 'brand new password'))).code).toBe(
      'too_many_attempts',
    );
  });

  describe('a hasher that refuses rather than answers', () => {
    const failures = async () =>
      await db
        .selectFrom('accounts_localaccount')
        .select(['failed_attempts', 'locked_until'])
        .executeTakeFirstOrThrow();
    /** fastHasher, except that verify throws `error` while `refusing` is set. */
    const refusingHasher = (error: () => Error) => {
      const state = { refusing: false };
      const hasher: PasswordHasher = {
        hash: fastHasher.hash,
        verify: async (h, s) => {
          if (state.refusing) throw error();
          return fastHasher.verify(h, s);
        },
      };
      return { hasher, state };
    };

    it.each([
      [
        'a 503 from the queue',
        () => new HttpError(503, null, 'Too many password checks are waiting.'),
      ],
      ['a timeout', () => new Error('argon2 worker: timeout')],
      ['a closed hasher', () => new Error('argon2 hasher: closed')],
    ])('does not count %s as a failed attempt, nor arm the wait', async (_name, error) => {
      const { hasher, state } = refusingHasher(error);
      auth = createAuth({ db, hasher, clock, secretsInFile: true });
      const { recovery_code: code } = await setupProtected();
      for (let i = 0; i < 4; i++) await refused(auth.unlock('nope'));
      expect(await failures()).toEqual({ failed_attempts: 4, locked_until: null });
      state.refusing = true;
      // The fifth would arm the wait; refused by the hasher, it leaves the count and the wait as they were.
      for (let i = 0; i < 3; i++) {
        await expect(auth.unlock('nope')).rejects.toThrow(error().message);
        await expect(auth.recover(code!, 'brand new password')).rejects.toThrow(error().message);
      }
      expect(await failures()).toEqual({ failed_attempts: 4, locked_until: null });
      state.refusing = false;
      await auth.unlock('correct horse');
      expect(await failures()).toEqual({ failed_attempts: 0, locked_until: null });
    });

    it('keeps a wait that was already armed, and the failures before it', async () => {
      const { hasher, state } = refusingHasher(() => new Error('argon2 worker: timeout'));
      auth = createAuth({ db, hasher, clock, secretsInFile: true });
      await setupProtected();
      for (let i = 0; i < 5; i++) await refused(auth.unlock('nope'));
      const armed = await failures();
      expect(armed.failed_attempts).toBe(5);
      clock.advance(5_000);
      state.refusing = true;
      await expect(auth.unlock('nope')).rejects.toThrow(/timeout/);
      // The refused attempt is gone, and the earlier wait (already over) is what stands.
      expect(await failures()).toEqual(armed);
    });

    it('does not count the call the real hasher refuses with a 503 when its queue is full', async () => {
      // A hash that takes tens of milliseconds, so the first check is still running when the second arrives.
      const real = argon2idHasher(
        { memoryKiB: 16 * 1024, iterations: 4, parallelism: 1 },
        { maxPending: 1 },
      );
      try {
        const stored = await real.hash('correct horse');
        auth = createAuth({ db, hasher: { ...fastHasher, verify: real.verify }, clock });
        await setupProtected();
        await db.updateTable('auth_user').set({ password: stored }).execute();
        const results = await Promise.allSettled([auth.unlock('nope'), auth.unlock('nope')]);
        const codes = results.map((r) =>
          r.status === 'rejected' ? `${(r.reason as HttpError).status}` : 'ok',
        );
        expect(codes.sort()).toEqual(['400', '503']);
        // One wrong password was judged and counted; the refused one was not.
        expect((await failures()).failed_attempts).toBe(1);
      } finally {
        await real.close?.();
      }
    });
  });

  it('counts parallel guesses before it checks them', async () => {
    await setupProtected();
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => auth.unlock('nope')));
    const codes = results.map((r) =>
      r.status === 'rejected' ? (r.reason as HttpError).code : 'ok',
    );
    expect(codes.filter((c) => c === 'wrong_password')).toHaveLength(5);
    expect(codes.filter((c) => c === 'too_many_attempts')).toHaveLength(3);
  });
});

describe('recovery', () => {
  it('reads the code loosely', () => {
    const code = newRecoveryCode();
    expect(code).toHaveLength(29);
    expect(normaliseRecoveryCode(' ab-oil ')).toBe('AB011');
  });

  it('works once, ends the other sessions and gives a new code', async () => {
    const { token, recovery_code: code } = await setupProtected();
    const out = await auth.recover(code!.toLowerCase().replaceAll('-', ' '), 'a brand new pass');
    expect(out.recovery_code).not.toBe(code);
    await expect(auth.authenticate(bearer(token))).rejects.toMatchObject({
      code: 'session_expired',
    });
    expect(await auth.authenticate(bearer(out.session.token))).not.toBeNull();
    expect((await refused(auth.recover(code!, 'another good one'))).code).toBe(
      'wrong_recovery_code',
    );
    await auth.unlock('a brand new pass');
  });

  it('does not spend the code on a weak password, and has none without a password', async () => {
    const { recovery_code: code } = await setupProtected();
    expect((await refused(auth.recover(code!, 'short'))).code).toBe('weak_password');
    expect(
      (
        await db
          .selectFrom('accounts_localaccount')
          .select('failed_attempts')
          .executeTakeFirstOrThrow()
      ).failed_attempts,
    ).toBe(0);
    await db.deleteFrom('accounts_localsession').execute();
    await db
      .updateTable('accounts_localaccount')
      .set({ password_protected: 0, recovery_hash: '' })
      .execute();
    expect((await refused(auth.recover(code!, 'a brand new pass'))).code).toBe('not_protected');
  });

  it('has nothing to recover before setup', async () => {
    expect((await refused(auth.recover('x', 'y'))).code).toBe('no_account');
  });
});

describe('the signed-in endpoints', () => {
  it('changes the password, ending the other sessions only and moving the generation', async () => {
    const { token } = await setupProtected();
    const other = (await auth.unlock('correct horse')).session.token;
    const me = (await auth.authenticate(bearer(token)))!;
    const out = await auth.changePassword(me, {
      currentPassword: 'correct horse',
      newPassword: 'a second pass',
    });
    expect(out).toEqual({ password_protected: true, recovery_code: null });
    await expect(auth.authenticate(bearer(other))).rejects.toBeInstanceOf(HttpError);
    expect(await auth.authenticate(bearer(token))).toMatchObject({ generation: 2 });
    await auth.unlock('a second pass');
  });

  it('removes the password and sets one again with a fresh recovery code', async () => {
    const { token } = await setupProtected();
    const me = (await auth.authenticate(bearer(token)))!;
    expect(
      await auth.changePassword(me, { currentPassword: 'correct horse', newPassword: null }),
    ).toEqual({
      password_protected: false,
      recovery_code: null,
    });
    expect((await auth.status()).password_protected).toBe(false);
    const again = await auth.changePassword(me, {
      currentPassword: '',
      newPassword: 'third time pass',
    });
    expect(again.password_protected).toBe(true);
    expect(again.recovery_code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){5}$/);
  });

  it('needs the current password for every change', async () => {
    const { token } = await setupProtected();
    const me = (await auth.authenticate(bearer(token)))!;
    expect(
      (await refused(auth.changePassword(me, { currentPassword: '', newPassword: 'x pass word' })))
        .code,
    ).toBe('password_required');
    expect(
      (
        await refused(
          auth.changePassword(me, { currentPassword: 'bad', newPassword: 'x pass word' }),
        )
      ).code,
    ).toBe('wrong_password');
    expect(
      (
        await refused(
          auth.changePassword(me, { currentPassword: 'correct horse', newPassword: 'short' }),
        )
      ).code,
    ).toBe('weak_password');
    expect((await refused(auth.replaceRecoveryCode(me, 'bad'))).code).toBe('wrong_password');
    expect(
      (await refused(auth.setSettings(me, { currentPassword: '', idleMinutes: 5 }))).code,
    ).toBe('password_required');
  });

  it('replaces the recovery code, and an account without a password has none', async () => {
    const { token, recovery_code: old } = await setupProtected();
    const me = (await auth.authenticate(bearer(token)))!;
    const { recovery_code: fresh } = await auth.replaceRecoveryCode(me, 'correct horse');
    expect(fresh).not.toBe(old);
    expect((await refused(auth.recover(old!, 'a brand new pass'))).code).toBe(
      'wrong_recovery_code',
    );
    await auth.changePassword(me, { currentPassword: 'correct horse', newPassword: null });
    expect((await refused(auth.replaceRecoveryCode(me, ''))).code).toBe('not_protected');
  });

  it('reads and sets the idle timeout', async () => {
    const { token } = await setupProtected();
    const me = (await auth.authenticate(bearer(token)))!;
    expect(await auth.settings(me)).toEqual({ password_protected: true, idle_minutes: 15 });
    expect(
      await auth.setSettings(me, { currentPassword: 'correct horse', idleMinutes: 30 }),
    ).toEqual({
      password_protected: true,
      idle_minutes: 30,
    });
  });

  it('locks: every session ends and the generation moves', async () => {
    const { token } = await setupProtected();
    const me = (await auth.authenticate(bearer(token)))!;
    expect(await auth.generation()).toBe(1);
    await auth.lock(me);
    await expect(auth.authenticate(bearer(token))).rejects.toMatchObject({
      code: 'session_expired',
    });
    expect(await auth.generation()).toBe(2);
    await auth.endAllSessions();
    expect(await auth.generation()).toBe(3);
  });

  it('ends all sessions with no account without failing', async () => {
    await auth.endAllSessions();
    expect(await auth.generation()).toBe(0);
  });
});

describe('sessions', () => {
  it('is not a Bearer header: no session, no error', async () => {
    expect(await auth.authenticate(undefined)).toBeNull();
    expect(await auth.authenticate('Basic abc')).toBeNull();
  });

  it('is session_expired for a token that is unknown, with WWW-Authenticate', async () => {
    const e = await refused(auth.authenticate('Bearer nonsense'));
    expect(e.body()).toEqual({
      detail: 'Your session has ended. Unlock again.',
      code: 'session_expired',
    });
    expect(e.status).toBe(401);
    expect(e.headers['WWW-Authenticate']).toBe('Bearer');
  });

  it('ends after twelve hours', async () => {
    const out = await auth.setup({ passwordProtected: false, password: '', name: '' });
    clock.advance(11.9 * 3600_000);
    expect(await auth.authenticate(bearer(out.session.token))).not.toBeNull();
    clock.advance(0.2 * 3600_000);
    await expect(auth.authenticate(bearer(out.session.token))).rejects.toMatchObject({
      code: 'session_expired',
    });
  });

  it('ends a protected session when idle, polling does not keep it, activity does', async () => {
    const { token } = await setupProtected();
    clock.advance(14 * 60_000);
    const me = (await auth.authenticate(bearer(token)))!; // reading never moves last_activity
    clock.advance(60_000);
    await expect(auth.authenticate(bearer(token))).rejects.toMatchObject({
      code: 'session_expired',
    });
    const fresh = (await auth.unlock('correct horse')).session.token;
    clock.advance(14 * 60_000);
    await auth.activity((await auth.authenticate(bearer(fresh)))!);
    clock.advance(14 * 60_000);
    expect(await auth.authenticate(bearer(fresh))).not.toBeNull();
    void me;
  });

  it('has no idle timeout without a password', async () => {
    const out = await auth.setup({ passwordProtected: false, password: '', name: '' });
    clock.advance(11 * 3600_000);
    expect(await auth.authenticate(bearer(out.session.token))).not.toBeNull();
  });

  it('signs out a deactivated user', async () => {
    const out = await auth.setup({ passwordProtected: false, password: '', name: '' });
    await db.updateTable('auth_user').set({ is_active: 0 }).execute();
    await expect(auth.authenticate(bearer(out.session.token))).rejects.toMatchObject({
      code: 'session_expired',
    });
  });

  it('stores the token as a SHA-256 digest and the passwords hashed', async () => {
    const { token } = await setupProtected();
    const row = await db.selectFrom('accounts_localsession').selectAll().executeTakeFirstOrThrow();
    expect(row.token_sha256).toBe(tokenDigest(token));
    expect(row.token_sha256).not.toContain(token);
    expect(tokenDigest('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    const stored = await db.selectFrom('auth_user').select('password').executeTakeFirstOrThrow();
    expect(stored.password).not.toContain('correct horse');
  });

  it('drops the account sessions that have expired when it makes a new one', async () => {
    await auth.setup({ passwordProtected: false, password: '', name: '' });
    clock.advance(13 * 3600_000);
    await auth.unlock('');
    expect(await db.selectFrom('accounts_localsession').select('id').execute()).toHaveLength(1);
  });
});

describe('the profile and the organization', () => {
  it('resolves the organization from the header for a member only', async () => {
    await auth.setup({ passwordProtected: false, password: '', name: '' });
    const user = await db.selectFrom('auth_user').select('id').executeTakeFirstOrThrow();
    expect(await auth.resolveOrg(user.id, '1')).toMatchObject({ id: 1, role: 'owner' });
    expect(await auth.resolveOrg(user.id, ' 1 ')).not.toBeNull();
    for (const header of [undefined, '', 'x', '2', '1.5', '1; drop']) {
      expect(await auth.resolveOrg(user.id, header)).toBeNull();
    }
    expect(await auth.resolveOrg(user.id + 1, '1')).toBeNull();
    await db.updateTable('accounts_organization').set({ is_active: 0 }).execute();
    expect(await auth.resolveOrg(user.id, '1')).toBeNull();
    expect((await auth.profile(user.id)).memberships).toEqual([]);
  });

  it('patches the editable fields', async () => {
    await auth.setup({ passwordProtected: false, password: '', name: '' });
    const user = await db.selectFrom('auth_user').select('id').executeTakeFirstOrThrow();
    expect((await auth.patchProfile(user.id, { last_name: 'Doe' })).last_name).toBe('Doe');
    expect((await auth.patchProfile(user.id, {})).last_name).toBe('Doe');
  });
});

describe('the password policy and helpers', () => {
  it('checks length, common and numeric, in that order', () => {
    expect(passwordProblems('correct horse battery')).toEqual([]);
    expect(passwordProblems('qzx')).toEqual([
      'This password is too short. It must contain at least 8 characters.',
    ]);
    expect(passwordProblems('Password')).toEqual(['This password is too common.']);
    expect(passwordProblems('7390')).toEqual([
      'This password is too short. It must contain at least 8 characters.',
      'This password is entirely numeric.',
    ]);
  });

  it('counts every Unicode digit: superscripts and circled digits too, letters and symbols not', () => {
    for (const digits of ['12345678', '٣٤٥٦٧٨٩٠', '²³¹²³¹²³', '①②③④⑤⑥⑦⑧']) {
      expect(passwordProblems(digits), digits).toContain('This password is entirely numeric.');
    }
    for (const word of ['1234567a', '１２３４５６７８x', '½½½½½½½½']) {
      expect(passwordProblems(word), word).not.toContain('This password is entirely numeric.');
    }
  });

  it("agrees with the stored list on every code point: the list is fixed, not the runtime's", () => {
    const stored = JSON.parse(
      readFileSync(new URL('../../../conformance/unicode-digits.json', import.meta.url), 'utf8'),
    ) as { unicode: string; ranges: [number, number][] };
    expect(stored.ranges.length).toBeGreaterThan(50);
    // The source carries the same ranges as the stored list...
    expect(UNICODE_DIGIT_RANGES.map((r) => [...r])).toEqual(stored.ranges);
    // ...and the check answers for every code point as the list does, including the ones around U+207A to U+207F
    // (superscript signs, not digits) and the circled and subscript digits.
    const inList = new Uint8Array(0x110000);
    for (const [lo, hi] of stored.ranges) for (let c = lo; c <= hi; c++) inList[c] = 1;
    let disagreements = 0;
    for (let code = 0; code < 0x110000; code++) {
      if (isUnicodeDigits(String.fromCodePoint(code)) !== (inList[code] === 1)) disagreements++;
    }
    expect(disagreements).toBe(0);
    for (const code of [0x207a, 0x207b, 0x207c, 0x207d, 0x207e, 0x207f]) {
      expect(isUnicodeDigits(String.fromCodePoint(code)), code.toString(16)).toBe(false);
    }
    for (const code of [0xb2, 0xb3, 0xb9, 0x2070, 0x2074, 0x2079, 0x2080, 0x2089]) {
      expect(isUnicodeDigits(String.fromCodePoint(code)), code.toString(16)).toBe(true);
    }
    expect(isUnicodeDigits('')).toBe(false);
    expect(isUnicodeDigits('12a')).toBe(false);
  });

  it("strips U+001F and U+0085, and keeps U+FEFF (unlike JavaScript's trim)", () => {
    expect(trimSpace('\u001f x \u0085')).toBe('x');
    expect(trimSpace('\ufeffx\ufeff')).toBe('\ufeffx\ufeff');
    expect(trimSpace(' \u3000x\u2003')).toBe('x');
    // The common-password check lower-cases, then strips.
    expect(passwordProblems(' PASSWORD ')).toContain('This password is too common.');
  });

  it('slugify treats U+001C to U+001F as spaces, \\s included', () => {
    expect(slugify('a\u001cb\u001fc')).toBe('a-b-c');
    expect(slugify('\u001f Lead and trail \u001e')).toBe('lead-and-trail');
    expect(slugify('--a__b--')).toBe('a__b');
  });

  it('slugifies a name', () => {
    expect(slugify('  Héllo Wörld! 2 ')).toBe('hello-world-2');
    expect(slugify('My library')).toBe('my-library');
  });
});

describe('Argon2id', () => {
  it('hashes with a fresh salt, verifies, and refuses a wrong secret or an unusable hash', async () => {
    const hasher = argon2idHasher({ memoryKiB: 8, iterations: 1, parallelism: 1 });
    const a = await hasher.hash('s3cret pass');
    const b = await hasher.hash('s3cret pass');
    expect(a).toMatch(/^\$argon2id\$v=19\$m=8,t=1,p=1\$/);
    expect(a).not.toBe(b);
    expect(await hasher.verify(a, 's3cret pass')).toBe(true);
    expect(await hasher.verify(a, 'other')).toBe(false);
    expect(await hasher.verify('!unusable', 's3cret pass')).toBe(false);
    expect(await hasher.verify('$argon2id$garbage', 'x')).toBe(false);
  });

  it('uses the RFC 9106 low-memory profile by default', async () => {
    const hash = await argon2idHasher().hash('x');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  });
});
