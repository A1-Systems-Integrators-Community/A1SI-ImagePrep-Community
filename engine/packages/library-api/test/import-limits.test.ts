// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The size limits of a picture brought in, the PNG body check, display names and the temp sweep.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanDisplayName } from '../src/ingest.js';
import { headerProbe } from '../src/probe.js';
import { DEFAULT_LIMITS } from '../src/safety.js';
import { TMP_GRACE_MS, sweepTmp } from '../src/tmp-sweep.js';
import { makeLibraryApp, png, type TestApi } from './helpers.js';
import { addImage } from './add-image.js';

let api: TestApi;
beforeAll(async () => {
  api = await makeLibraryApp({ api: { limits: { maxFileSize: 2000 } } });
});
afterAll(async () => {
  await api.close();
});

describe('the size limit', () => {
  it('refuses a picture over it', async () => {
    const big = Buffer.concat([png([1, 2, 3], 400, 300), Buffer.alloc(3000)]);
    expect((await addImage(api, 'big.png', big)).body.code).toBe('file_too_large');
    expect((await addImage(api, 'ok.png', png())).status).toBe(200);
  });

  it('lets an empty file through: it is of no type', async () => {
    expect((await addImage(api, 'a.png', Buffer.alloc(0))).body.code).toBe('unsupported_type');
  });
});

describe('the PNG body', () => {
  it('a good header over a corrupt chunk is invalid_image (the PNG verify)', async () => {
    const data = Buffer.from(png([9, 9, 9], 20, 20));
    data[45] = data[45]! ^ 0xff; // inside IDAT: its CRC no longer matches
    const r = await addImage(api, 'bad.png', data);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('invalid_image');
  });

  it("a bomb's size is refused before its chunks are checked", async () => {
    const data = Buffer.from(png([9, 9, 9], 20, 20));
    data.writeUInt32BE(20_000, 16); // IHDR width and height, without fixing the chunk's CRC
    data.writeUInt32BE(20_000, 20);
    await expect(headerProbe.parse(data, DEFAULT_LIMITS)).rejects.toMatchObject({
      code: 'decompression_bomb',
    });
    const ok = Buffer.from(png([9, 9, 9], 20, 20));
    ok.writeUInt32BE(30, 16); // a small size with a bad CRC is the chunk check's refusal
    await expect(headerProbe.parse(ok, DEFAULT_LIMITS)).rejects.toMatchObject({
      code: 'invalid_image',
    });
  });

  it('a PNG cut before IEND is invalid_image', async () => {
    const data = png([9, 9, 9], 20, 20);
    const r = await addImage(api, 'cut.png', data.subarray(0, data.length - 12));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('invalid_image');
  });
});

describe('display names', () => {
  it('drops control, bidi, zero-width and line-separator characters', () => {
    expect(cleanDisplayName('pay\u202Egnp.exe')).toBe('paygnp.exe');
    expect(cleanDisplayName('a\u200Bb\uFEFFc\u2028d\u0007e.png')).toBe('abcde.png');
    expect(cleanDisplayName('  plain name.jpg ')).toBe('plain name.jpg');
    expect(cleanDisplayName('\u202E\u200B')).toBe('');
  });
});

describe('the tmp sweep', () => {
  it('removes old bundle files only', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sweep-'));
    const now = Date.now();
    const old = new Date(now - TMP_GRACE_MS - 10_000);
    for (const name of ['bundle-old', 'other-old']) {
      writeFileSync(path.join(dir, name), 'x');
      utimesSync(path.join(dir, name), old, old);
    }
    writeFileSync(path.join(dir, 'bundle-young'), 'x');
    mkdirSync(path.join(dir, 'bundle-folder'));
    utimesSync(path.join(dir, 'bundle-folder'), old, old);
    if (process.platform !== 'win32') {
      symlinkSync(path.join(dir, 'other-old'), path.join(dir, 'bundle-link'));
    }
    expect(await sweepTmp(dir, now)).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(
      [
        'other-old',
        'bundle-folder',
        'bundle-young',
        ...(process.platform !== 'win32' ? ['bundle-link'] : []),
      ].sort(),
    );
  });

  it('a missing folder sweeps nothing', async () => {
    expect(await sweepTmp(path.join(tmpdir(), 'no-such-folder-imageprep'))).toBe(0);
  });
});
