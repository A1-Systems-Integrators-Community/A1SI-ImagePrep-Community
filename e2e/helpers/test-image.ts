// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const TEST_IMAGE_PATH = join(FIXTURES_DIR, 'test-image.png');

/**
 * Generate a minimal 100x100 red PNG file for import tests.
 * Uses a raw PNG binary (no canvas/sharp dependency needed).
 */
export async function generateTestImage(): Promise<string> {
  await mkdir(dirname(TEST_IMAGE_PATH), { recursive: true });

  // Build a minimal valid PNG: 100x100 solid red (#FF0000)
  const width = 100;
  const height = 100;

  // PNG signature
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR chunk
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // color type: RGB
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdr = buildChunk('IHDR', ihdrData);

  // IDAT chunk -- build raw image data, then deflate
  // Each row: filter byte (0) + RGB pixels
  const rawRowSize = 1 + width * 3;
  const rawData = Buffer.alloc(rawRowSize * height);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * rawRowSize;
    rawData[rowOffset] = 0; // no filter
    for (let x = 0; x < width; x++) {
      const pixelOffset = rowOffset + 1 + x * 3;
      rawData[pixelOffset] = 255; // R
      rawData[pixelOffset + 1] = 0; // G
      rawData[pixelOffset + 2] = 0; // B
    }
  }

  // Use Node zlib to deflate
  const { deflateSync } = await import('node:zlib');
  const compressed = deflateSync(rawData);
  const idat = buildChunk('IDAT', compressed);

  // IEND chunk
  const iend = buildChunk('IEND', Buffer.alloc(0));

  // Combine all parts
  const png = Buffer.concat([signature, ihdr, idat, iend]);
  await writeFile(TEST_IMAGE_PATH, png);

  console.log(`[setup] Test image generated at ${TEST_IMAGE_PATH}`);
  return TEST_IMAGE_PATH;
}

function buildChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuffer, data]);
  const crc = crc32(crcInput);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc, 0);

  return Buffer.concat([length, typeBuffer, data, crcBuffer]);
}

function crc32(buf: Buffer): number {
  // Standard CRC-32 implementation for PNG
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// Multi-format fixture support
// The other fixture files are committed (e2e/fixtures/README.md).
// ---------------------------------------------------------------------------

/** Resolve a fixture file by name relative to e2e/fixtures/ */
function getFixturePath(name: string): string {
  return join(FIXTURES_DIR, name);
}

/** All available fixture paths, keyed by purpose */
export const FIXTURES = {
  png: getFixturePath('test-image.png'),
  jpeg: getFixturePath('test-photo.jpg'),
  portrait: getFixturePath('test-portrait.jpg'),
  landscape: getFixturePath('test-landscape.png'),
  large: getFixturePath('test-large.jpg'),
  webp: getFixturePath('test-photo.webp'),
  corrupt: getFixturePath('test-corrupt.jpg'),
  empty: getFixturePath('test-empty.png'),
  invalid: getFixturePath('test-invalid.txt'),
  square: getFixturePath('test-square.png'),
} as const;
