// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Files on the user's disk for the routes that take paths (import by path, library export and import): a scenario lists
// them, a run makes them in a temp folder (`{{disk}}`) or the engine's data folder (`{{data}}`), and removes them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { crc32 } from 'node:zlib';

export interface ZipMember {
  name: string;
  /** The member's content: text, or a fixture's bytes (`conformance/`), else empty. */
  text?: string;
  fixture?: string;
}

export type DiskEntry = {
  /** Relative to the disk folder, or to the engine's data folder with `inData`. */
  path: string;
  inData?: boolean;
  /** A copy of a fixture; `append` puts text after it (another picture of the same pixels). */
  fixture?: string;
  append?: string;
  text?: string;
  /** A sparse file of this many bytes. */
  bytes?: number;
  dir?: boolean;
  symlink?: string;
  fifo?: boolean;
  /** A stored (uncompressed) ZIP of these members. */
  zip?: ZipMember[];
  /** The file's mode, set last (`0` makes it unreadable). */
  mode?: number;
};

/** A stored ZIP: enough for a `.imageprep` bundle, byte for byte the same on every run. */
export function storedZip(members: readonly { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  for (const m of members) {
    const name = Buffer.from(m.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc32(m.data), 14);
    local.writeUInt32LE(m.data.length, 18);
    local.writeUInt32LE(m.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(at, 42);
    parts.push(local, name, m.data);
    directory.push(central, name);
    at += local.length + name.length + m.data.length;
  }
  const size = directory.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(members.length, 8);
  end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

export interface Disk {
  /** The temp folder's real path (no symlinked part, as `inside_library` compares real paths). */
  dir: string;
  cleanup(): void;
}

function within(base: string, rel: string): string {
  const file = path.resolve(base, rel);
  if (!file.startsWith(path.resolve(base) + path.sep))
    throw new Error(`disk entry outside its folder: ${rel}`);
  return file;
}

/** Makes `entries`; `dataDir` is the engine's data folder ('' when the caller does not know it). */
export function materializeDisk(
  entries: readonly DiskEntry[],
  readFixture: (fixture: string) => Buffer,
  dataDir: string,
): Disk {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-disk-')));
  const made: string[] = [];
  const cleanup = () => {
    for (const file of made.reverse()) fs.rmSync(file, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    for (const e of entries) {
      if (e.inData && !dataDir)
        throw new Error(`disk entry ${e.path} needs the engine's data folder`);
      const file = within(e.inData ? dataDir : dir, e.path);
      if (e.inData) made.push(file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (e.dir) fs.mkdirSync(file, { recursive: true });
      else if (e.symlink !== undefined) fs.symlinkSync(e.symlink, file);
      else if (e.fifo) execFileSync('mkfifo', [file]);
      else if (e.zip) {
        const members = e.zip.map((m) => ({
          name: m.name,
          data: m.fixture ? readFixture(m.fixture) : Buffer.from(m.text ?? ''),
        }));
        fs.writeFileSync(file, storedZip(members));
      } else if (e.bytes !== undefined) {
        fs.writeFileSync(file, '');
        fs.truncateSync(file, e.bytes);
      } else {
        fs.writeFileSync(file, e.fixture ? readFixture(e.fixture) : (e.text ?? ''));
        if (e.append) fs.appendFileSync(file, e.append);
      }
      if (e.mode !== undefined) fs.chmodSync(file, e.mode);
    }
  } catch (error) {
    cleanup();
    throw error;
  }
  return { dir, cleanup };
}
