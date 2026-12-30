// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Password policy, recovery codes and session tokens. Nothing here logs.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { isUnicodeDigits, trimSpace } from '@imageprep/contract';
import { COMMON_PASSWORDS_GZ_BASE64 } from './common-passwords.js';

export const PASSWORD_MAX_LENGTH = 128;
export const PASSWORD_MIN_LENGTH = 8;

// Crockford base32: no I, L, O or U to misread.
export const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const RECOVERY_LENGTH = 24;

// Which characters are digits: `contract`'s fixed list, not the runtime's Unicode tables.
export { isUnicodeDigits };

let common: Set<string> | undefined;

/** The 20,000 most common passwords (`common-passwords.ts`, which carries their attribution), lower case. */
export function commonPasswords(): Set<string> {
  common ??= new Set(
    gunzipSync(Buffer.from(COMMON_PASSWORDS_GZ_BASE64, 'base64'))
      .toString('utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  );
  return common;
}

/** The refusal messages for a new password (length, common, numeric, in that order); empty when it is acceptable. */
export function passwordProblems(password: string): string[] {
  const length = [...password].length; // code points, not UTF-16 units
  if (length > PASSWORD_MAX_LENGTH) {
    return [`A password can't be longer than ${PASSWORD_MAX_LENGTH} characters.`];
  }
  const problems: string[] = [];
  if (length < PASSWORD_MIN_LENGTH) {
    problems.push(
      `This password is too short. It must contain at least ${PASSWORD_MIN_LENGTH} characters.`,
    );
  }
  if (commonPasswords().has(trimSpace(password.toLowerCase())))
    problems.push('This password is too common.');
  if (isUnicodeDigits(password)) problems.push('This password is entirely numeric.');
  return problems;
}

export function newRecoveryCode(): string {
  let code = '';
  for (let i = 0; i < RECOVERY_LENGTH; i++)
    code += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
  return code.match(/.{4}/g)!.join('-');
}

/** Upper case, no hyphens or spaces, and the letters Crockford reads as digits (O as 0, I and L as 1). */
export function normalizeRecoveryCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/\s+/g, '')
    .replaceAll('-', '')
    .replace(/[OIL]/g, (c) => (c === 'O' ? '0' : '1'));
}

export const newSessionToken = (): string => randomBytes(32).toString('base64url');

export const tokenDigest = (token: string): string =>
  createHash('sha256').update(token, 'utf8').digest('hex');
