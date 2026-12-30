// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Signed, short-lived URLs for the image-file proxy.
//
// `<img>` tags can't send an `Authorization` header, so a file URL carries a signature instead of the session token.
// The signature names the exact path, the user and the account's session generation, and expires. The key is derived
// from the profile's secret key and this launch's token, so links die with the launch; a lock or a password change
// raises the generation, which kills them at once. The expiry is rounded up to the next WINDOW boundary plus TTL, so
// every call within a window returns the same URL and the browser cache keeps working.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const SALT = 'images.file-url';
export const TTL = 3600; // seconds
export const WINDOW = 900; // seconds
export const MAX_SIG_CHARS = 2048;
/** How much further off than any link's an expiry may be, for a clock that was put back a little. */
export const CLOCK_SLACK = 3600; // seconds

export interface FileSignerOptions {
  secretKey: string;
  launchToken: string;
  /** The session generation of the user's local account (0 without one). */
  generation: (userId: number) => Promise<number>;
  /** Seconds since the epoch; tests move it. */
  now?: () => number;
}

export interface FileSigner {
  signPath(path: string, userId: number, generation: number, now?: number): string;
  verify(sig: string, path: string, now?: number): Promise<number | null>;
}

const b64 = (data: Buffer | string): string => Buffer.from(data).toString('base64url');

export function createFileSigner(options: FileSignerOptions): FileSigner {
  // Both the secret and the launch token feed the key.
  const key = createHmac('sha256', options.secretKey)
    .update(`${SALT}\0${options.launchToken}`)
    .digest();
  const clock = options.now ?? (() => Date.now() / 1000);
  const mac = (payload: string): Buffer => createHmac('sha256', key).update(payload).digest();

  return {
    signPath(path, userId, generation, now) {
      const current = Math.floor(now ?? clock());
      const expires = (Math.floor(current / WINDOW) + 1) * WINDOW + TTL;
      const payload = b64(JSON.stringify({ p: path, u: userId, g: generation, e: expires }));
      return `${payload}.${b64(mac(payload))}`;
    },

    async verify(sig, path, now) {
      if (typeof sig !== 'string' || sig.length === 0 || sig.length > MAX_SIG_CHARS) return null;
      const parts = sig.split('.');
      if (
        parts.length !== 2 ||
        !/^[A-Za-z0-9_-]+$/.test(parts[0]!) ||
        !/^[A-Za-z0-9_-]+$/.test(parts[1]!)
      ) {
        return null;
      }
      const given = Buffer.from(parts[1]!, 'base64url');
      const want = mac(parts[0]!);
      if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
      let data: unknown;
      try {
        data = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8'));
      } catch {
        return null;
      }
      if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
      const d = data as Record<string, unknown>;
      if (d.p !== path) return null;
      const { e, u, g } = d;
      if (!Number.isSafeInteger(e) || !Number.isSafeInteger(u) || !Number.isSafeInteger(g))
        return null;
      const left = (e as number) - (now ?? clock());
      // Further off than any link's: made while the clock was ahead, it would live until then
      if (left <= 0 || left > WINDOW + TTL + CLOCK_SLACK) return null;
      if ((g as number) !== (await options.generation(u as number))) return null;
      return u as number;
    },
  };
}
