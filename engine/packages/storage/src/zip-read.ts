// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A bounded ZIP reader for hostile archives: the entry count is read from the end record before any entry is parsed,
// the central directory is read in chunks, every entry's declared size is enforced while it is inflated, and its CRC
// is checked at the end.
import { crc32, createInflateRaw } from 'node:zlib';
import { PassThrough, Readable, pipeline } from 'node:stream';
import type { FileHandle } from 'node:fs/promises';
import { ZipError } from './errors.js';

export interface ZipEntryInfo {
  name: string;
  compressedSize: number;
  size: number;
  method: number;
  flags: number;
  crc: number;
  isDir: boolean;
  localHeaderOffset: number;
}

export interface ZipReader {
  readonly fileSize: number;
  /** The count the end record claims (the Zip64 one when that is set). */
  readonly declaredEntries: number;
  readonly directoryOffset: number;
  readonly directorySize: number;
  entries(): AsyncGenerator<ZipEntryInfo>;
  list(): Promise<ZipEntryInfo[]>;
  openEntry(info: ZipEntryInfo): Readable;
}

export interface ReadZipOptions {
  /** More declared entries than this is refused before anything is allocated. */
  maxEntries?: number;
}

const bad = () => new ZipError();
const decoder = new TextDecoder('utf-8', { fatal: true });
const CHUNK = 1 << 20;

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await handle.read(buf, got, length - got, position + got);
    if (bytesRead === 0) throw bad();
    got += bytesRead;
  }
  return buf;
}

const safe = (n: bigint): number => {
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw bad();
  return Number(n);
};

export async function readZip(
  handle: FileHandle,
  options: ReadZipOptions = {},
): Promise<ZipReader> {
  const maxEntries = options.maxEntries ?? Number.MAX_SAFE_INTEGER;
  const fileSize = (await handle.stat()).size;
  if (fileSize < 22) throw bad();
  const tailLength = Math.min(fileSize, 22 + 0xffff);
  const tail = await readAt(handle, fileSize - tailLength, tailLength);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) {
      at = i;
      break;
    }
  }
  if (at < 0) throw bad();
  const endPos = fileSize - tailLength + at;
  let total = tail.readUInt16LE(at + 10);
  let cdSize = tail.readUInt32LE(at + 12);
  let cdOffset = tail.readUInt32LE(at + 16);
  if (tail.readUInt16LE(at + 4) !== 0 || tail.readUInt16LE(at + 6) !== 0) throw bad(); // one disk only
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    if (at < 20 || tail.readUInt32LE(at - 20) !== 0x07064b50) throw bad();
    const recordAt = safe(tail.readBigUInt64LE(at - 12));
    if (recordAt + 56 > endPos) throw bad();
    const rec = await readAt(handle, recordAt, 56);
    if (rec.readUInt32LE(0) !== 0x06064b50) throw bad();
    total = safe(rec.readBigUInt64LE(32));
    cdSize = safe(rec.readBigUInt64LE(40));
    cdOffset = safe(rec.readBigUInt64LE(48));
  }
  if (total > maxEntries) throw bad();
  if (cdOffset + cdSize > endPos || total * 46 > cdSize) throw bad();

  async function* entries(): AsyncGenerator<ZipEntryInfo> {
    let pending: Buffer = Buffer.alloc(0);
    let read = 0;
    let count = 0;
    const seen = new Set<string>();
    while (count < total) {
      while (
        pending.length < 46 ||
        pending.length <
          46 + pending.readUInt16LE(28) + pending.readUInt16LE(30) + pending.readUInt16LE(32)
      ) {
        if (read >= cdSize) throw bad();
        const n = Math.min(CHUNK, cdSize - read);
        pending = Buffer.concat([pending, await readAt(handle, cdOffset + read, n)]);
        read += n;
      }
      if (pending.readUInt32LE(0) !== 0x02014b50) throw bad();
      const nameLen = pending.readUInt16LE(28);
      const extraLen = pending.readUInt16LE(30);
      const commentLen = pending.readUInt16LE(32);
      const flags = pending.readUInt16LE(8);
      let size = pending.readUInt32LE(24);
      let compressedSize = pending.readUInt32LE(20);
      let offset = pending.readUInt32LE(42);
      if (pending.readUInt16LE(34) !== 0) throw bad();
      const rawName = pending.subarray(46, 46 + nameLen);
      const extra = pending.subarray(46 + nameLen, 46 + nameLen + extraLen);
      let name: string;
      try {
        name = decoder.decode(rawName);
      } catch {
        throw bad();
      }
      if (name === '' || name.includes('\0')) throw bad();
      for (let p = 0; p + 4 <= extra.length;) {
        const id = extra.readUInt16LE(p);
        const len = extra.readUInt16LE(p + 2);
        if (p + 4 + len > extra.length) throw bad();
        if (id === 1) {
          let q = p + 4;
          const take = () => {
            if (q + 8 > p + 4 + len) throw bad();
            const v = safe(extra.readBigUInt64LE(q));
            q += 8;
            return v;
          };
          if (size === 0xffffffff) size = take();
          if (compressedSize === 0xffffffff) compressedSize = take();
          if (offset === 0xffffffff) offset = take();
        }
        p += 4 + len;
      }
      if (seen.has(name)) throw bad();
      seen.add(name);
      count++;
      const consumed = 46 + nameLen + extraLen + commentLen;
      yield {
        name,
        compressedSize,
        size,
        method: pending.readUInt16LE(10),
        flags,
        crc: pending.readUInt32LE(16),
        isDir: name.endsWith('/'),
        localHeaderOffset: offset,
      };
      pending = pending.subarray(consumed);
    }
  }

  function openEntry(info: ZipEntryInfo): Readable {
    if (info.flags & 0x1 || (info.method !== 0 && info.method !== 8)) throw bad();
    async function* chunks(): AsyncGenerator<Buffer> {
      if (info.localHeaderOffset + 30 > cdOffset) throw bad();
      const lh = await readAt(handle, info.localHeaderOffset, 30);
      if (lh.readUInt32LE(0) !== 0x04034b50) throw bad();
      const start = info.localHeaderOffset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
      if (start + info.compressedSize > cdOffset) throw bad();
      const raw = Readable.from(
        (async function* () {
          for (let done = 0; done < info.compressedSize;) {
            const n = Math.min(64 * 1024, info.compressedSize - done);
            yield await readAt(handle, start + done, n);
            done += n;
          }
        })(),
      );
      const inflater = info.method === 8 ? createInflateRaw() : new PassThrough();
      pipeline(raw, inflater, () => undefined);
      let produced = 0;
      let crc = 0;
      try {
        for await (const chunk of inflater) {
          produced += chunk.length;
          if (produced > info.size) throw bad(); // a stream that outgrows its declared size
          crc = crc32(chunk, crc);
          yield chunk as Buffer;
        }
      } catch (e) {
        inflater.destroy();
        raw.destroy();
        throw e instanceof ZipError ? e : bad();
      }
      if (produced !== info.size || crc >>> 0 !== info.crc) throw bad();
    }
    return Readable.from(chunks(), { objectMode: false });
  }

  return {
    fileSize,
    declaredEntries: total,
    directoryOffset: cdOffset,
    directorySize: cdSize,
    entries,
    async list() {
      const out: ZipEntryInfo[] = [];
      for await (const e of entries()) out.push(e);
      return out;
    },
    openEntry,
  };
}
