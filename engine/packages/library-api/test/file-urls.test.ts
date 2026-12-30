// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Signed file links.
import { describe, expect, it } from 'vitest';
import { WINDOW, TTL, createFileSigner } from '../src/file-urls.js';

const PATH = '/api/v1/images/0b6f/file/';
const T0 = 1_800_000_000; // a window boundary
const make = (over: { generation?: number; launchToken?: string } = {}) => {
  let generation = over.generation ?? 1;
  const signer = createFileSigner({
    secretKey: 'k'.repeat(40),
    launchToken: over.launchToken ?? 'L'.repeat(43),
    generation: async () => generation,
  });
  return { signer, bump: () => generation++ };
};

describe('signed file links', () => {
  it('round-trips the user', async () => {
    const { signer } = make();
    expect(await signer.verify(signer.signPath(PATH, 42, 1, T0), PATH, T0)).toBe(42);
  });
  it('refuses another path', async () => {
    const { signer } = make();
    expect(
      await signer.verify(signer.signPath(PATH, 42, 1, T0), '/api/v1/images/other/file/', T0),
    ).toBeNull();
  });
  it('refuses a tampered or malformed signature', async () => {
    const { signer } = make();
    const sig = signer.signPath(PATH, 42, 1, T0);
    const last = sig.at(-1) === 'A' ? 'B' : 'A';
    expect(await signer.verify(sig.slice(0, -1) + last, PATH, T0)).toBeNull();
    for (const bad of [
      'not-a-signature',
      '',
      'a.b.c',
      'a.',
      '.b',
      'ä.b',
      'x'.repeat(3000),
      `${sig}.x`,
    ]) {
      expect(await signer.verify(bad, PATH, T0)).toBeNull();
    }
    expect(await signer.verify(undefined as unknown as string, PATH, T0)).toBeNull();
  });
  it('is valid for the TTL, then expires', async () => {
    const { signer } = make();
    const sig = signer.signPath(PATH, 42, 1, T0);
    const expires = T0 + WINDOW + TTL;
    expect(await signer.verify(sig, PATH, expires - 1)).toBe(42);
    expect(await signer.verify(sig, PATH, expires)).toBeNull();
  });
  it('is not valid for longer than that when the clock was ahead as it was made', async () => {
    const { signer } = make();
    const day = 24 * 3600;
    expect(await signer.verify(signer.signPath(PATH, 42, 1, T0 + day), PATH, T0)).toBeNull();
    // a small correction, as a time server makes, costs nothing
    expect(await signer.verify(signer.signPath(PATH, 42, 1, T0 + 600), PATH, T0)).toBe(42);
  });
  it('gives the same URL within a window and a new one in the next', () => {
    const { signer } = make();
    const first = signer.signPath(PATH, 42, 1, T0);
    expect(signer.signPath(PATH, 42, 1, T0 + WINDOW - 1)).toBe(first);
    expect(signer.signPath(PATH, 42, 1, T0 + WINDOW)).not.toBe(first);
  });
  it('is bound to the user', () => {
    const { signer } = make();
    expect(signer.signPath(PATH, 42, 1, T0)).not.toBe(signer.signPath(PATH, 43, 1, T0));
  });
  it('dies when the generation moves (lock or password change)', async () => {
    const { signer, bump } = make();
    const sig = signer.signPath(PATH, 42, 1, T0);
    bump();
    expect(await signer.verify(sig, PATH, T0)).toBeNull();
  });
  it('dies with the launch: another launch token or secret does not verify', async () => {
    const a = make();
    const b = make({ launchToken: 'M'.repeat(43) });
    const sig = a.signer.signPath(PATH, 42, 1, T0);
    expect(await b.signer.verify(sig, PATH, T0)).toBeNull();
    const c = createFileSigner({
      secretKey: 'z'.repeat(40),
      launchToken: 'L'.repeat(43),
      generation: async () => 1,
    });
    expect(await c.verify(sig, PATH, T0)).toBeNull();
  });
  it('refuses a validly signed payload that is not a payload', async () => {
    const { signer } = make();
    const { createHmac } = await import('node:crypto');
    const key = createHmac('sha256', 'k'.repeat(40))
      .update(`images.file-url\0${'L'.repeat(43)}`)
      .digest();
    const forge = (body: string) => {
      const payload = Buffer.from(body).toString('base64url');
      return `${payload}.${createHmac('sha256', key).update(payload).digest().toString('base64url')}`;
    };
    for (const body of [
      'not json',
      '[]',
      'null',
      JSON.stringify({ p: PATH, u: 'x', g: 1, e: T0 + 3000 }),
      JSON.stringify({ p: PATH, u: 1, g: 1 }),
      JSON.stringify({ p: PATH, u: 1, g: 1.5, e: T0 + 3000 }),
    ]) {
      expect(await signer.verify(forge(body), PATH, T0)).toBeNull();
    }
    expect(
      await signer.verify(forge(JSON.stringify({ p: PATH, u: 7, g: 1, e: T0 + 3000 })), PATH, T0),
    ).toBe(7);
  });
  it('uses the clock when no time is given', async () => {
    const { signer } = make();
    expect(await signer.verify(signer.signPath(PATH, 5, 1), PATH)).toBe(5);
  });
});
