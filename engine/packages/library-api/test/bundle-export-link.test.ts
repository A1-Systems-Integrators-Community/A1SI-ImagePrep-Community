// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The export's last step is `link` then `unlink` (a file created at the destination meanwhile is never replaced).
// What `link` answers depends on the filesystem, so it is replaced here: EEXIST is the 409, a filesystem without hard
// links falls back to the check and `rename`, anything else fails the export and leaves no temp file.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestApi } from './helpers.js';

const linkFails = vi.hoisted(() => ({ code: '', before: null as null | (() => Promise<void>) }));

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    link: async (from: string, to: string) => {
      await linkFails.before?.();
      if (linkFails.code) {
        throw Object.assign(new Error(linkFails.code), { code: linkFails.code });
      }
      return real.link(from, to);
    },
  };
});

const { makeLibraryApp } = await import('./helpers.js');

let api: TestApi;
let out: string;
beforeEach(async () => {
  api = await makeLibraryApp();
  out = path.join(api.dir, '..', `out-link-${path.basename(api.dir)}`);
  await mkdir(out, { recursive: true });
});
afterEach(async () => {
  linkFails.code = '';
  linkFails.before = null;
  await api.close();
});

const exportTo = (file: string) =>
  api.json<{ code?: string; counts?: Record<string, number> }>({
    method: 'POST',
    url: '/api/v1/library/export/',
    payload: { path: file },
    main: true,
  });
const leftovers = async () => (await readdir(out)).filter((n) => !n.endsWith('.imageprep'));

describe('export: link, then unlink', () => {
  it('a file that appears at the destination meanwhile is kept: 409 exists', async () => {
    const target = path.join(out, 'race.imageprep');
    linkFails.before = () => writeFile(target, 'theirs');
    const r = await exportTo(target);
    expect([r.status, r.body.code]).toEqual([409, 'exists']);
    expect(await readFile(target, 'utf8')).toBe('theirs');
    expect(await leftovers()).toEqual([]);
  });

  it.each(['EXDEV', 'EPERM', 'ENOTSUP'])(
    'without hard links (%s) it renames instead',
    async (code) => {
      linkFails.code = code;
      const target = path.join(out, `${code}.imageprep`);
      const r = await exportTo(target);
      expect(r.status).toBe(200);
      expect((await readFile(target)).subarray(0, 2).toString('latin1')).toBe('PK');
      expect(await leftovers()).toEqual([]);
    },
  );

  it('the fallback still refuses a destination that appeared', async () => {
    const target = path.join(out, 'late.imageprep');
    linkFails.code = 'EXDEV';
    linkFails.before = () => writeFile(target, 'theirs');
    const r = await exportTo(target);
    expect([r.status, r.body.code]).toEqual([409, 'exists']);
    expect(await readFile(target, 'utf8')).toBe('theirs');
  });

  it('a Cancel that arrives while the file is put in place is too late: the export succeeded', async () => {
    const id = '7b0c3c1e-52b4-4f0e-9a53-2f4d0d9a1c11';
    const cancels: number[] = [];
    linkFails.before = async () => {
      const url = `/api/v1/library/transfers/${id}/cancel/`;
      cancels.push((await api.call({ method: 'POST', url, main: true })).statusCode);
    };
    const target = path.join(out, 'done.imageprep');
    const r = await api.json({
      method: 'POST',
      url: '/api/v1/library/export/',
      payload: { path: target, transfer: { id } },
      main: true,
    });
    expect([cancels, r.status]).toEqual([[204], 200]);
    expect((await readFile(target)).subarray(0, 2).toString('latin1')).toBe('PK');
    expect(await leftovers()).toEqual([]);
  });

  it('any other failure fails the export and removes the temp file', async () => {
    linkFails.code = 'EIO';
    const r = await exportTo(path.join(out, 'io.imageprep'));
    expect(r.status).toBe(500);
    expect(await readdir(out)).toEqual([]);
  });
});
