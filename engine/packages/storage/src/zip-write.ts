// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A streaming ZIP writer with no dependencies: data descriptors (the sizes follow the data), UTF-8 names, Zip64 when
// a size, an offset or the entry count needs it (or when asked). Memory stays at one chunk whatever the file size.
import { crc32, createDeflateRaw } from 'node:zlib';
import { PassThrough, Readable, type Transform, type Writable } from 'node:stream';
import { ZipError } from './errors.js';

export type ZipSource = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
export type Sink = (chunk: Uint8Array) => Promise<void>;

export interface AddOptions {
  method?: 'store' | 'deflate';
  /** The size when known: a file past 4 GiB needs a Zip64 local header, decided before its data. */
  size?: number;
  zip64?: 'auto' | 'always';
  mtime?: Date;
}

interface Written {
  name: Buffer;
  flags: number;
  method: number;
  time: number;
  date: number;
  crc: number;
  csize: number;
  size: number;
  offset: number;
  zip64: boolean;
}

const U32 = 0xffffffff;
const ZIP64_AT = 0xffff0000;

export function dosTime(d: Date): { time: number; date: number } {
  // Most tools read the DOS fields as local time (the format has no zone), so the local fields are written.
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** A `Sink` over a Node writable, honouring backpressure and surfacing its errors. */
export function writableSink(w: Writable): Sink {
  return (chunk) =>
    new Promise<void>((resolve, reject) => {
      if (w.destroyed) return reject(new Error('the sink is closed'));
      const onError = (e: Error) => settle(e);
      const onClose = () => settle(new Error('the sink is closed'));
      const settle = (e?: Error) => {
        w.off('error', onError);
        w.off('close', onClose);
        w.off('drain', onDrain);
        if (e) reject(e);
        else resolve();
      };
      const onDrain = () => settle();
      w.once('error', onError);
      // a destroyed stream (the client went away) never drains: its close ends the wait
      w.once('close', onClose);
      const ok = w.write(chunk, (err) => {
        if (err) settle(err);
      });
      if (ok) settle();
      else w.once('drain', onDrain);
    });
}

export class ZipWriter {
  private readonly out: Sink;
  private readonly entries: Written[] = [];
  private position = 0;
  private finished = false;
  private readonly always: boolean;

  private readonly deflate: () => Transform;

  constructor(
    sink: Sink | Writable,
    options: {
      zip64?: 'auto' | 'always';
      /** Tests: the raw deflate stream of each entry (default `createDeflateRaw`). */
      deflate?: () => Transform;
    } = {},
  ) {
    this.out = typeof sink === 'function' ? sink : writableSink(sink);
    this.always = options.zip64 === 'always';
    this.deflate = options.deflate ?? (() => createDeflateRaw());
  }

  get bytesWritten(): number {
    return this.position;
  }

  private async emit(chunk: Uint8Array): Promise<void> {
    this.position += chunk.length;
    await this.out(chunk);
  }

  /** Adds a file. `source` may be a function: it runs before anything is written, so one that throws (a file that
   *  is gone) leaves the archive untouched and the caller can skip the entry. */
  async addFile(
    name: string,
    source: ZipSource | (() => Promise<ZipSource> | ZipSource),
    options: AddOptions = {},
  ): Promise<void> {
    if (this.finished) throw new Error('the archive is finished');
    const data = typeof source === 'function' ? await source() : source;
    const nameBytes = Buffer.from(name, 'utf8');
    if (nameBytes.length === 0 || nameBytes.length > 0xffff || nameBytes.includes(0)) {
      throw new ZipError();
    }
    const zip64 = this.always || options.zip64 === 'always' || (options.size ?? 0) >= ZIP64_AT;
    const method = options.method === 'store' ? 0 : 8;
    const { time, date } = dosTime(options.mtime ?? new Date());
    const flags = 0x0008 | 0x0800;
    const offset = this.position;
    const extra = zip64 ? Buffer.alloc(20) : Buffer.alloc(0);
    if (zip64) {
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(16, 2);
    }
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(zip64 ? 45 : 20, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(zip64 ? U32 : 0, 18);
    header.writeUInt32LE(zip64 ? U32 : 0, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    header.writeUInt16LE(extra.length, 28);
    await this.emit(Buffer.concat([header, nameBytes, extra]));

    let crc = 0;
    let size = 0;
    let csize = 0;
    const deflater = method === 8 ? this.deflate() : null;
    const forward = async (chunk: Uint8Array) => {
      csize += chunk.length;
      await this.emit(chunk);
    };
    if (deflater) {
      // The sink failing ends the consumer below; it destroys the deflater, which then never drains: its `close` ends
      // a wait for 'drain', so the producer stops and its source (and file handle) is released.
      let failure: unknown;
      const done = (async () => {
        for await (const chunk of deflater) await forward(chunk as Buffer);
      })();
      done.catch((e: unknown) => {
        failure = e;
        deflater.destroy();
      });
      deflater.on('error', () => undefined);
      /** One 'drain' or 'close' listener per wait, removed when it settles. */
      const drained = () =>
        new Promise<void>((resolve, reject) => {
          const fail = () => reject(failure ?? new ZipError());
          if (deflater.destroyed) return fail();
          const settle = (ok: boolean) => () => {
            deflater.off('drain', onDrain);
            deflater.off('close', onClose);
            if (ok) resolve();
            else fail();
          };
          const onDrain = settle(true);
          const onClose = settle(false);
          deflater.on('drain', onDrain);
          deflater.on('close', onClose);
        });
      try {
        for await (const chunk of data) {
          crc = crc32(chunk, crc);
          size += chunk.length;
          if (!deflater.write(chunk)) await drained();
        }
        deflater.end();
        await done;
      } catch (e) {
        deflater.destroy();
        throw e;
      }
    } else {
      for await (const chunk of data) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        await forward(chunk);
      }
    }
    if (!zip64 && (size >= U32 || csize >= U32)) throw new ZipError();
    const desc = Buffer.alloc(zip64 ? 24 : 16);
    desc.writeUInt32LE(0x08074b50, 0);
    desc.writeUInt32LE(crc >>> 0, 4);
    if (zip64) {
      desc.writeBigUInt64LE(BigInt(csize), 8);
      desc.writeBigUInt64LE(BigInt(size), 16);
    } else {
      desc.writeUInt32LE(csize, 8);
      desc.writeUInt32LE(size, 12);
    }
    await this.emit(desc);
    this.entries.push({
      name: nameBytes,
      flags,
      method,
      time,
      date,
      crc: crc >>> 0,
      csize,
      size,
      offset,
      zip64,
    });
  }

  addBuffer(name: string, data: Uint8Array, options: AddOptions = {}): Promise<void> {
    return this.addFile(name, [data], { ...options, size: data.length });
  }

  /** Writes the central directory and the end records. */
  async finish(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    const cdStart = this.position;
    for (const e of this.entries) {
      const big = e.zip64 || e.offset >= U32;
      const extra = Buffer.alloc(big ? 28 : 0);
      if (big) {
        extra.writeUInt16LE(1, 0);
        extra.writeUInt16LE(24, 2);
        extra.writeBigUInt64LE(BigInt(e.size), 4);
        extra.writeBigUInt64LE(BigInt(e.csize), 12);
        extra.writeBigUInt64LE(BigInt(e.offset), 20);
      }
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(big ? 45 : 20, 4);
      h.writeUInt16LE(big ? 45 : 20, 6);
      h.writeUInt16LE(e.flags, 8);
      h.writeUInt16LE(e.method, 10);
      h.writeUInt16LE(e.time, 12);
      h.writeUInt16LE(e.date, 14);
      h.writeUInt32LE(e.crc, 16);
      h.writeUInt32LE(big ? U32 : e.csize, 20);
      h.writeUInt32LE(big ? U32 : e.size, 24);
      h.writeUInt16LE(e.name.length, 28);
      h.writeUInt16LE(extra.length, 30);
      h.writeUInt32LE(big ? U32 : e.offset, 42);
      await this.emit(Buffer.concat([h, e.name, extra]));
    }
    const cdSize = this.position - cdStart;
    const count = this.entries.length;
    const needs64 = this.always || count >= 0xffff || cdStart >= U32 || cdSize >= U32;
    if (needs64) {
      const rec = Buffer.alloc(56 + 20);
      rec.writeUInt32LE(0x06064b50, 0);
      rec.writeBigUInt64LE(44n, 4);
      rec.writeUInt16LE(45, 12);
      rec.writeUInt16LE(45, 14);
      rec.writeBigUInt64LE(BigInt(count), 24);
      rec.writeBigUInt64LE(BigInt(count), 32);
      rec.writeBigUInt64LE(BigInt(cdSize), 40);
      rec.writeBigUInt64LE(BigInt(cdStart), 48);
      rec.writeUInt32LE(0x07064b50, 56);
      rec.writeBigUInt64LE(BigInt(this.position), 64);
      rec.writeUInt32LE(1, 72);
      await this.emit(rec);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(needs64 ? 0xffff : count, 8);
    end.writeUInt16LE(needs64 ? 0xffff : count, 10);
    end.writeUInt32LE(needs64 ? U32 : cdSize, 12);
    end.writeUInt32LE(needs64 ? U32 : cdStart, 16);
    await this.emit(end);
  }
}

export interface StreamEntry {
  name: string;
  /** Opened just before the entry is written; throwing skips the entry (it is not in the archive). */
  open: () => Promise<ZipSource>;
  size?: number;
  method?: 'store' | 'deflate';
}

/** A Readable of a ZIP of `entries`, produced as the consumer reads (backpressure). A source that fails to open is
 *  skipped and reported to `onSkip`; one that fails while being read breaks the stream (the client sees a truncated
 *  download, never a wrong file). */
export function zipStream(
  entries: AsyncIterable<StreamEntry> | Iterable<StreamEntry>,
  options: { onSkip?: (name: string, error: unknown) => void; zip64?: 'auto' | 'always' } = {},
): Readable {
  const out = new PassThrough();
  const writer = new ZipWriter(out, { zip64: options.zip64 });
  void (async () => {
    try {
      for await (const entry of entries) {
        let source: ZipSource;
        try {
          source = await entry.open();
        } catch (e) {
          options.onSkip?.(entry.name, e);
          continue;
        }
        await writer.addFile(entry.name, source, { size: entry.size, method: entry.method });
      }
      await writer.finish();
      out.end();
    } catch (e) {
      out.destroy(e instanceof Error ? e : new Error('zip failed'));
    }
  })();
  return out;
}
