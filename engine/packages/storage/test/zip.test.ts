// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The ZIP writer and the bounded reader: fixtures made by another ZIP writer, round trips, and the hostile cases.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, Readable, Writable, type Transform } from 'node:stream';
import { createDeflateRaw, type ZlibOptions } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ZipError, ZipWriter, dosTime, readZip, zipStream, type ZipReader } from '../src/index.js';
import { limit } from '../../../test/machine.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'zip-'));
const fixture = (n: string) => path.join(import.meta.dirname, 'fixtures', n);

async function withZip<T>(
  file: string,
  fn: (z: ZipReader) => Promise<T>,
  maxEntries?: number,
): Promise<T> {
  const handle = await open(file, 'r');
  try {
    return await fn(await readZip(handle, { maxEntries }));
  } finally {
    await handle.close();
  }
}
const drain = async (r: Readable) => {
  const chunks: Buffer[] = [];
  for await (const c of r) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
};
const bad = (p: Promise<unknown>) =>
  p.then(
    () => 'none',
    (e) => (e instanceof ZipError ? e.code : String(e)),
  );

async function build(fn: (w: ZipWriter) => Promise<void>, zip64?: 'always'): Promise<string> {
  const file = path.join(dir, `${Math.random().toString(36).slice(2)}.zip`);
  const chunks: Buffer[] = [];
  const w = new ZipWriter(async (c) => void chunks.push(Buffer.from(c)), { zip64 });
  await fn(w);
  await w.finish();
  writeFileSync(file, Buffer.concat(chunks));
  return file;
}

describe('reading archives another writer made', () => {
  it('lists and reads stored and deflated entries', async () => {
    await withZip(fixture('normal.zip'), async (z) => {
      const list = await z.list();
      expect(list.map((e) => e.name)).toEqual(['a.txt', 'dir/b.bin', 'uni-ü.txt']);
      expect(z.declaredEntries).toBe(3);
      expect((await drain(z.openEntry(list[0]!))).toString()).toBe('hello world\n'.repeat(10));
      expect(await drain(z.openEntry(list[1]!))).toEqual(
        Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
      );
    });
  });

  it('reads Zip64 local headers and descriptors', async () => {
    await withZip(fixture('zip64.zip'), async (z) => {
      const [one, two] = await z.list();
      expect((await drain(z.openEntry(one!))).length).toBe(100);
      expect((await drain(z.openEntry(two!))).toString()).toBe('2');
    });
  });

  it('refuses an entry that inflates past its declared size', async () => {
    await withZip(fixture('lying.zip'), async (z) => {
      const [entry] = await z.list();
      expect(entry!.size).toBe(3);
      expect(await bad(drain(z.openEntry(entry!)))).toBe('invalid_archive');
    });
  });
});

describe('round trip through our writer', () => {
  it('stores and deflates, with unicode names, descriptors and a matching CRC', async () => {
    const file = await build(async (w) => {
      await w.addBuffer('a/ü.txt', Buffer.from('hello'.repeat(1000)));
      await w.addBuffer('b.bin', Buffer.from([1, 2, 3]), { method: 'store' });
      await w.addFile(
        'c',
        (async function* () {
          yield Buffer.from('x');
          yield Buffer.from('y');
        })(),
        { method: 'store' },
      );
      await w.addFile('d', () => [Buffer.from('lazy')], {
        mtime: new Date('2001-02-03T04:05:06Z'),
      });
    });
    await withZip(file, async (z) => {
      const list = await z.list();
      expect(list.map((e) => e.name)).toEqual(['a/ü.txt', 'b.bin', 'c', 'd']);
      expect(list[0]!.compressedSize).toBeLessThan(list[0]!.size);
      expect((await drain(z.openEntry(list[0]!))).toString()).toBe('hello'.repeat(1000));
      expect((await drain(z.openEntry(list[2]!))).toString()).toBe('xy');
      expect((await drain(z.openEntry(list[3]!))).toString()).toBe('lazy');
    });
  });

  it('Zip64 always: local, central and end records', async () => {
    const file = await build(async (w) => {
      await w.addBuffer('one', Buffer.from('1'));
      await w.addFile('two', [Buffer.from('2')], { zip64: 'always', size: 1 });
    }, 'always');
    await withZip(file, async (z) => {
      expect(z.declaredEntries).toBe(2);
      const list = await z.list();
      expect((await drain(z.openEntry(list[1]!))).toString()).toBe('2');
    });
  });

  it('a file known to be over 4 GiB gets a Zip64 header (size only declared)', async () => {
    const file = await build(async (w) => {
      await w.addFile('small', [Buffer.from('s')], { size: 0xffff0000 + 1 });
    });
    await withZip(file, async (z) => {
      const [e] = await z.list();
      expect(e!.size).toBe(1);
    });
  });

  it(
    'more than 65535 entries writes the Zip64 end record and reads back its count',
    async () => {
      const file = await build(async (w) => {
        for (let i = 0; i < 65_536; i++)
          await w.addBuffer(`f${i}`, new Uint8Array(0), { method: 'store' });
      });
      await withZip(file, async (z) => {
        expect(z.declaredEntries).toBe(65_536);
        expect((await z.list()).length).toBe(65_536);
      });
    },
    limit(60_000),
  );

  it('refuses a bad name, a finished archive and an oversized store entry', async () => {
    const w = new ZipWriter(async () => undefined);
    await expect(w.addBuffer('', new Uint8Array(1))).rejects.toBeInstanceOf(ZipError);
    await expect(w.addBuffer('a\0b', new Uint8Array(1))).rejects.toBeInstanceOf(ZipError);
    await w.finish();
    await w.finish();
    await expect(w.addBuffer('x', new Uint8Array(1))).rejects.toThrow('finished');
    expect(w.bytesWritten).toBeGreaterThan(0);
  });

  it('a source that fails mid-read stops the entry with its error', async () => {
    const w = new ZipWriter(async () => undefined);
    async function* broken() {
      yield Buffer.from('a');
      throw new Error('read failed');
    }
    await expect(w.addFile('x', broken())).rejects.toThrow('read failed');
    await expect(w.addFile('y', broken(), { method: 'store' })).rejects.toThrow('read failed');
  });
});

describe('zipStream', () => {
  it('streams, and skips an entry whose source cannot be opened', async () => {
    const skipped: string[] = [];
    const stream = zipStream(
      [
        { name: 'a.txt', open: async () => [Buffer.from('A')] },
        {
          name: 'gone.txt',
          open: async () => {
            throw new Error('ENOENT');
          },
        },
        { name: 'b.txt', open: async () => [Buffer.from('B')], method: 'store' as const },
      ],
      { onSkip: (n) => skipped.push(n) },
    );
    const file = path.join(dir, 'stream.zip');
    writeFileSync(file, await drain(stream));
    expect(skipped).toEqual(['gone.txt']);
    await withZip(file, async (z) => {
      expect((await z.list()).map((e) => e.name)).toEqual(['a.txt', 'b.txt']);
    });
  });

  it('a source that breaks mid-read breaks the stream', async () => {
    async function* broken() {
      yield Buffer.from('a');
      throw new Error('boom');
    }
    const stream = zipStream([{ name: 'x', open: async () => broken() }]);
    await expect(drain(stream)).rejects.toThrow('boom');
  });

  it('a non-Error failure is still an error', async () => {
    // eslint-disable-next-line require-yield
    async function* broken(): AsyncGenerator<Buffer> {
      throw 'string';
    }
    await expect(drain(zipStream([{ name: 'x', open: async () => broken() }]))).rejects.toThrow(
      'zip failed',
    );
  });

  it('a closed sink is an error', async () => {
    const sink = new PassThrough();
    sink.destroy();
    const w = new ZipWriter(sink);
    await expect(w.addBuffer('x', Buffer.from('y'))).rejects.toThrow();
  });

  it('a sink destroyed while deflating ends the entry and releases its source', async () => {
    let writes = 0;
    // a slow client that goes away: it never drains, and is destroyed after a few chunks
    const sink = new Writable({
      highWaterMark: 1024,
      write(_chunk, _encoding, callback) {
        writes += 1;
        if (writes === 3) setImmediate(() => sink.destroy());
        else setImmediate(callback);
      },
    });
    let released = false;
    async function* source() {
      try {
        for (let i = 0; i < 10_000; i++) yield randomBytes(64 * 1024);
      } finally {
        released = true;
      }
    }
    const w = new ZipWriter(sink);
    await expect(w.addFile('big.bin', source())).rejects.toThrow();
    expect(released).toBe(true);
    expect(writes).toBeLessThan(10_000);
  });

  it('waits for the deflater with one listener at a time, removed when it settles', async () => {
    let deflater: Transform | undefined;
    const base = { drain: 0, close: 0 };
    let most = 0;
    let waits = 0;
    const w = new ZipWriter(
      new Writable({ write: (_c, _e, cb) => setImmediate(cb) }), // a slow sink: the deflater backs up
      {
        deflate: () => {
          // zlib streams take the Transform options at runtime; the types leave them out
          deflater = createDeflateRaw({ highWaterMark: 1024 } as ZlibOptions);
          base.drain = deflater.listenerCount('drain');
          base.close = deflater.listenerCount('close');
          deflater.on('newListener', (event) => {
            if (event === 'drain') waits += 1;
          });
          return deflater;
        },
      },
    );
    async function* source() {
      for (let i = 0; i < 64; i++) {
        if (deflater) {
          most = Math.max(
            most,
            deflater.listenerCount('drain') - base.drain,
            deflater.listenerCount('close') - base.close,
          );
        }
        yield randomBytes(16 * 1024);
      }
    }
    await w.addFile('r.bin', source());
    expect(waits).toBeGreaterThan(5); // backpressure really happened
    expect(most).toBeLessThanOrEqual(1);
    expect(deflater!.listenerCount('drain')).toBe(base.drain);
  });

  it('a sink that fails while the deflater is full rejects with its own error', async () => {
    let calls = 0;
    const w = new ZipWriter(async () => {
      calls += 1;
      if (calls === 3) throw new Error('client gone');
      await new Promise((r) => setTimeout(r, 1));
    });
    async function* source() {
      for (let i = 0; i < 1000; i++) yield randomBytes(64 * 1024);
    }
    await expect(w.addFile('x.bin', source())).rejects.toThrow('client gone');
  });

  it('a sink destroyed while it is full ends a stored entry too', async () => {
    const sink = new Writable({
      highWaterMark: 16,
      write() {
        // never calls back: the buffer fills and the writer waits on 'drain'
        setImmediate(() => sink.destroy());
      },
    });
    const w = new ZipWriter(sink);
    await expect(
      w.addFile('x', [Buffer.alloc(1024), Buffer.alloc(1024)], { method: 'store' }),
    ).rejects.toThrow();
  });

  it('dosTime writes the local fields', () => {
    const d = new Date(2026, 11, 9, 13, 45, 30);
    expect(dosTime(d)).toEqual({
      time: (13 << 11) | (45 << 5) | 15,
      date: ((2026 - 1980) << 9) | (12 << 5) | 9,
    });
    expect(dosTime(new Date(1970, 0, 1)).date >> 9).toBe(0);
  });

  it('honours backpressure of a slow reader', async () => {
    const big = Buffer.alloc(1 << 20, 7);
    const stream = zipStream([{ name: 'big', open: async () => [big, big, big], method: 'store' }]);
    let n = 0;
    for await (const c of stream) n += (c as Buffer).length;
    expect(n).toBeGreaterThan(3 << 20);
  });
});

describe('hostile archives', () => {
  const raw = (b: Buffer, name: string) => {
    const f = path.join(dir, name);
    writeFileSync(f, b);
    return f;
  };
  const good = () => readFileSync(fixture('normal.zip'));
  const openBad = (f: string, max?: number) => bad(withZip(f, (z) => z.list(), max));

  it('too small, no end record, a lying comment length', async () => {
    expect(await openBad(raw(Buffer.alloc(10), 'tiny'))).toBe('invalid_archive');
    expect(await openBad(raw(Buffer.alloc(100), 'noend'))).toBe('invalid_archive');
    const g = good();
    g.writeUInt16LE(5, g.length - 2);
    expect(await openBad(raw(g, 'comment'))).toBe('invalid_archive');
  });

  it('more entries than allowed is refused before they are read', async () => {
    expect(await openBad(fixture('normal.zip'), 2)).toBe('invalid_archive');
  });

  it('an end record whose count the directory cannot hold', async () => {
    const g = good();
    g.writeUInt16LE(60000, g.length - 12);
    g.writeUInt16LE(60000, g.length - 14);
    expect(await openBad(raw(g, 'count'))).toBe('invalid_archive');
  });

  it('a directory that runs past the file, or short of its count', async () => {
    const g = good();
    const cdSize = g.readUInt32LE(g.length - 10);
    g.writeUInt32LE(cdSize + 1000, g.length - 10);
    expect(await openBad(raw(g, 'pastend'))).toBe('invalid_archive');
    const h = good();
    h.writeUInt16LE(3, h.length - 12);
    h.writeUInt16LE(3, h.length - 14);
    h.writeUInt32LE(46 * 3, h.length - 10);
    expect(await openBad(raw(h, 'short'))).toBe('invalid_archive');
  });

  it('a bad entry signature, a multi-disk archive, a duplicate name, a bad or NUL name', async () => {
    const g = good();
    const cd = g.readUInt32LE(g.length - 6);
    const sigBroken = Buffer.from(g);
    sigBroken.writeUInt32LE(0, cd);
    expect(await openBad(raw(sigBroken, 'sig'))).toBe('invalid_archive');
    const disk = Buffer.from(g);
    disk.writeUInt16LE(1, disk.length - 22 + 4);
    expect(await openBad(raw(disk, 'disk'))).toBe('invalid_archive');
    const startDisk = Buffer.from(g);
    startDisk.writeUInt16LE(1, cd + 34);
    expect(await openBad(raw(startDisk, 'startdisk'))).toBe('invalid_archive');
    const nul = Buffer.from(g);
    nul[cd + 46] = 0;
    expect(await openBad(raw(nul, 'nul'))).toBe('invalid_archive');
    const utf = Buffer.from(g);
    utf[cd + 46] = 0xff;
    expect(await openBad(raw(utf, 'utf8'))).toBe('invalid_archive');
    const dup = await build(async (w) => {
      await w.addBuffer('same', Buffer.from('1'));
      await w.addBuffer('same', Buffer.from('2'));
    });
    expect(await openBad(dup)).toBe('invalid_archive');
  });

  it('a Zip64 end record that is missing or points wrong', async () => {
    const file = await build(
      async (w) => void (await w.addBuffer('a', Buffer.from('1'))),
      'always',
    );
    const g = readFileSync(file);
    const noLocator = Buffer.from(g);
    noLocator.writeUInt32LE(0, g.length - 22 - 20);
    expect(await openBad(raw(noLocator, 'nolocator'))).toBe('invalid_archive');
    const pointer = Buffer.from(g);
    pointer.writeBigUInt64LE(10n ** 6n, g.length - 22 - 12);
    expect(await openBad(raw(pointer, 'pointer'))).toBe('invalid_archive');
    const huge = Buffer.from(g);
    huge.writeBigUInt64LE(2n ** 60n, g.length - 22 - 12);
    expect(await openBad(raw(huge, 'huge'))).toBe('invalid_archive');
    const wrongSig = Buffer.from(g);
    const at = Number(g.readBigUInt64LE(g.length - 22 - 12));
    wrongSig.writeUInt32LE(0, at);
    expect(await openBad(raw(wrongSig, 'wrongsig'))).toBe('invalid_archive');
  });

  it('a Zip64 extra that is truncated or short of fields', async () => {
    const file = await build(
      async (w) => void (await w.addBuffer('a', Buffer.from('1'))),
      'always',
    );
    const g = readFileSync(file);
    const cd = g.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const nameLen = g.readUInt16LE(cd + 28);
    const extra = cd + 46 + nameLen;
    const longer = Buffer.from(g);
    longer.writeUInt16LE(200, extra + 2);
    expect(await openBad(raw(longer, 'extralong'))).toBe('invalid_archive');
    const short = Buffer.from(g);
    short.writeUInt16LE(8, extra + 2);
    expect(await openBad(raw(short, 'extrashort'))).toBe('invalid_archive');
    const huge = Buffer.from(g);
    huge.writeBigUInt64LE(2n ** 62n, extra + 4);
    expect(await openBad(raw(huge, 'extrahuge'))).toBe('invalid_archive');
  });

  it('entries that cannot be opened: encrypted, unknown method, bad offset, bad local header', async () => {
    await withZip(fixture('normal.zip'), async (z) => {
      const [first] = await z.list();
      expect(() => z.openEntry({ ...first!, flags: 1 })).toThrow(ZipError);
      expect(() => z.openEntry({ ...first!, method: 12 })).toThrow(ZipError);
      expect(
        await bad(drain(z.openEntry({ ...first!, localHeaderOffset: z.directoryOffset }))),
      ).toBe('invalid_archive');
      expect(await bad(drain(z.openEntry({ ...first!, localHeaderOffset: 3 })))).toBe(
        'invalid_archive',
      );
      expect(await bad(drain(z.openEntry({ ...first!, compressedSize: 1 << 20 })))).toBe(
        'invalid_archive',
      );
      expect(await bad(drain(z.openEntry({ ...first!, crc: 1 })))).toBe('invalid_archive');
      expect(await bad(drain(z.openEntry({ ...first!, size: first!.size + 1 })))).toBe(
        'invalid_archive',
      );
    });
  });

  it('corrupt deflate data is an invalid archive', async () => {
    const g = good();
    g[30 + 5 + 3] = 0xff;
    g[30 + 5 + 4] = 0xff;
    const f = raw(g, 'corrupt');
    await withZip(f, async (z) => {
      const [first] = await z.list();
      expect(await bad(drain(z.openEntry(first!)))).toBe('invalid_archive');
    });
  });
});
