// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `Image.exif_data` from `POST /images/` through the composed app: the bounded reader and the
// one stored shape, the photo's own Orientation (never its thumbnail's), what the database takes (no NUL), and the
// 256 KiB cap on a non-TIFF block, all read by the real parse worker bundle in a confined child. The reader's own
// cases are proved in `exif`.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EXIF_MAX_BYTES } from '@imageprep/exif';
import { convertFormat, makeRaster } from '@imageprep/pixels';
import { connectServer, jpegWithExif, pngWithExif, type ApiClient } from '@imageprep/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { composeApp, type EngineApp } from '../src/index.js';
import path from 'node:path';
import { LAUNCH, MAIN, SECRETS, buildUploadWorker, cleanup, tempDir } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

let server: Server;
let app: EngineApp;
let client: ApiClient;

// Composing the app opens and migrates the database, starts the queue and the hasher's worker: 0.3 s on a healthy runner,
// but the default 10 s hook limit was hit on a Windows runner that was also running Vitest's other worker.
beforeAll(async () => {
  let handler: EngineApp['listener'] = (_req, res) => res.end();
  server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const distDir = path.join(tempDir(), 'dist');
  await buildUploadWorker(distDir);
  app = await composeApp(
    {
      launchToken: LAUNCH,
      mainToken: MAIN,
      allowedOrigin: 'app://imageprep',
      host: `127.0.0.1:${port}`,
      dataDir: tempDir(),
      installDir: path.join(tempDir(), 'shared'),
      secrets: SECRETS,
      env: 'development',
      log: () => {},
    },
    { distDir },
  );
  handler = app.listener;
  client = connectServer(`http://127.0.0.1:${port}`, LAUNCH, MAIN);
  await client.signIn();
}, limit(60_000));

afterAll(async () => {
  await app.close();
  await new Promise((resolve) => server.close(resolve));
  cleanup();
});

const raster = makeRaster(64, 48, 3, 'srgb', new Uint8Array(64 * 48 * 3).fill(120));
const jpeg = async () => (await convertFormat(raster, { format: 'jpeg' })).bytes;
const png = async () => (await convertFormat(raster, { format: 'png' })).bytes;

/** Blocks with their header (`Exif\\0\\0`), then a big-endian TIFF structure. */
const PHOTO_BLOCK = Buffer.from(
  'RXhpZgAATU0AKgAAAAgAAgEPAAIAAAAIAAAAJgESAAMAAAABAAYAAAAAAC5UZXN0Q2FtAAAEAQMAAwAAAAEABgAAARIAAwAAAAEAAQAAAgEABAAAAAEAAABkAgIABAAAAAEAAAELAAAAAP/Y/9sAQwAGBAUGBQQGBgUGBwcGCAoQCgoJCQoUDg8MEBcUGBgXFBYWGh0lHxobIxwWFiAsICMmJykqKRkfLTAtKDAlKCko/9sAQwEHBwcKCAoTCgoTKBoWGigoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgo/8AAEQgADAAQAwEiAAIRAQMRAf/EABUAAQEAAAAAAAAAAAAAAAAAAAAI/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABQBAQAAAAAAAAAAAAAAAAAAAAD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCVAAf/2Q==',
  'base64',
);
/** Artist `ab\\0cd`. */
const ARTIST_WITH_NUL = Buffer.from(
  'RXhpZgAATU0AKgAAAAgAAQE7AAIAAAAGAAAAGgAAAABhYgBjZAA=',
  'base64',
);

describe('a picture brought in keeps its EXIF', () => {
  it("stores the photo's Orientation, not its thumbnail's, and never the thumbnail IFD", async () => {
    // Orientation 6 and Make in the 0th IFD; a thumbnail IFD that says Orientation 1
    const r = await client.bring('photo.jpg', jpegWithExif(await jpeg(), PHOTO_BLOCK));
    expect(r.status).toBe(200);
    expect(r.body['exif_data']).toEqual({ Orientation: 6, Make: 'TestCam' });
  });

  it('keeps a text tag with an inner NUL as printable characters only (jsonb refused it)', async () => {
    const r = await client.bring('photo.jpg', jpegWithExif(await jpeg(), ARTIST_WITH_NUL));
    expect(r.status).toBe(200);
    expect(r.body['exif_data']).toEqual({ Artist: 'abcd' });
  });

  it('is empty for a file with no EXIF', async () => {
    const r = await client.bring('plain.png', await png());
    expect(r.status).toBe(200);
    expect(r.body['exif_data']).toEqual({});
  });
});

describe('the 256 KiB cap', () => {
  // a TIFF structure with an empty 0th IFD, padded to `length` bytes
  const padded = (length: number) =>
    Buffer.concat([
      Buffer.from('Exif\0\0II*\0\x08\0\0\0\0\0\0\0\0\0', 'latin1'),
      Buffer.alloc(length - 20),
    ]);

  it('refuses a PNG whose block is one byte over (exif_too_large)', async () => {
    const block = padded(6 + EXIF_MAX_BYTES + 1);
    const r = await client.bring('big.png', pngWithExif(await png(), block));
    expect(r.body.code).toBe('exif_too_large');
  });

  it('accepts exactly 256 KiB', async () => {
    const block = padded(6 + EXIF_MAX_BYTES);
    const r = await client.bring('edge.png', pngWithExif(await png(), block));
    expect(r.status).toBe(200);
  });
});
