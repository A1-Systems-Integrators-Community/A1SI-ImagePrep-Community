// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The proof library as the proofs see it: the pinned public sources (manifest/sources.json) and the variants made from
 * them (manifest/derived.json, what `library.mjs derive` built). Each item knows its tier, format, tags and what the app
 * is expected to do with it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { LIBRARY_DIR, MANIFEST_DIR } from './env';

export type Tier = 'social' | 'consumer' | 'prosumer' | 'professional';

export interface Expect {
  /** Import codes any of which is a correct refusal (the file must be refused, with one of these). */
  refused?: string[];
  /** Damaged inside a valid header: refused at import, or accepted and then failed cleanly by the job. */
  damaged?: boolean;
  /** The result is recorded, not asserted (an edge whose right answer is not decided). */
  observe?: boolean;
  orientation?: number;
  hasGps?: boolean;
  hasIcc?: boolean;
  skewDegrees?: number;
  maxPixels?: boolean;
}

/** A file of the library: its row of the manifest, with every field the row has, and where it is on the disk. */
export interface LibItem {
  id: string;
  tier: Tier;
  format: string;
  ext: string;
  file: string;
  present: boolean;
  bytes: number;
  width?: number;
  height?: number;
  tags: string[];
  bucket?: string;
  expect?: Expect;
  derived: boolean;
  from?: string;
  reference?: string;
  title?: string;
  licence?: string;
  author?: string;
  sha256?: string;
}

type SourceRow = Omit<LibItem, 'ext' | 'present' | 'derived' | 'title' | 'licence' | 'author' | 'tags'> & {
  tags?: string[];
  origin?: { title?: string };
  licence?: { name?: string; author?: string };
};

type DerivedRow = Omit<LibItem, 'file' | 'present' | 'bytes' | 'derived' | 'tags'> & { tags?: string[] };

/** What `library.mjs derive` measured in a file it built. */
type LockRow = Partial<Pick<LibItem, 'sha256' | 'bytes' | 'width' | 'height'>>;

const readJson = <T>(file: string, fallback: T): T => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as T) : fallback);

export class Library {
  readonly items: LibItem[];
  private byId = new Map<string, LibItem>();

  constructor(items: LibItem[]) {
    this.items = items;
    for (const item of items) this.byId.set(item.id, item);
  }

  get(id: string): LibItem {
    const item = this.byId.get(id);
    if (!item) throw new Error(`no library item ${id}`);
    return item;
  }

  find(id: string): LibItem | undefined {
    return this.byId.get(id);
  }

  /** Items that are on disk, matching every given field. `tag` and `tags` need all of them; `idPrefix` is a prefix. */
  select(q: {
    tier?: Tier | Tier[];
    format?: string | string[];
    bucket?: string | string[];
    tag?: string;
    tags?: string[];
    idPrefix?: string;
    notTag?: string;
    derived?: boolean;
    refused?: boolean;
    limit?: number;
    minMP?: number;
    maxMP?: number;
  }): LibItem[] {
    const many = <T>(v: T | T[] | undefined): T[] | undefined => (v === undefined ? undefined : Array.isArray(v) ? v : [v]);
    const tiers = many(q.tier);
    const formats = many(q.format);
    const buckets = many(q.bucket);
    const tags = [...(q.tags ?? []), ...(q.tag ? [q.tag] : [])];
    const out = this.items.filter((i) => {
      if (!i.present) return false;
      if (tiers && !tiers.includes(i.tier)) return false;
      if (formats && !formats.includes(i.format)) return false;
      if (buckets && !(i.bucket && buckets.includes(i.bucket))) return false;
      if (tags.some((t) => !i.tags.includes(t))) return false;
      if (q.notTag && i.tags.includes(q.notTag)) return false;
      if (q.idPrefix && !i.id.startsWith(q.idPrefix)) return false;
      if (q.derived !== undefined && i.derived !== q.derived) return false;
      if (q.refused !== undefined && Boolean(i.expect?.refused) !== q.refused) return false;
      const mp = ((i.width ?? 0) * (i.height ?? 0)) / 1e6;
      if (q.minMP !== undefined && mp < q.minMP) return false;
      if (q.maxMP !== undefined && mp > q.maxMP) return false;
      return true;
    });
    return q.limit ? out.slice(0, q.limit) : out;
  }

  /** What the app should accept: not marked as refused, and an image the pipeline can decode. */
  accepted(q: Parameters<Library['select']>[0]): LibItem[] {
    return this.select({ ...q, refused: false });
  }

}

/** The items of a manifest folder. */
export function loadItems(manifests = MANIFEST_DIR): LibItem[] {
  const items: LibItem[] = [];
  for (const { origin, licence, ...row } of readJson<SourceRow[]>(path.join(manifests, 'sources.json'), [])) {
    const file = path.join(LIBRARY_DIR, row.file);
    items.push({
      ...row,
      ext: path.extname(row.file).slice(1),
      file,
      present: fs.existsSync(file),
      tags: row.tags ?? [],
      derived: false,
      title: origin?.title,
      licence: licence?.name,
      author: licence?.author,
    });
  }
  const lock = readJson<{ derived: Record<string, LockRow> }>(path.join(LIBRARY_DIR, 'lock.json'), { derived: {} }).derived;
  for (const row of readJson<DerivedRow[]>(path.join(manifests, 'derived.json'), [])) {
    const file = path.join(LIBRARY_DIR, 'derived', `${row.id}.${row.ext}`);
    const present = fs.existsSync(file);
    const built = lock[row.id] ?? {};
    items.push({
      ...row,
      ...built,
      file,
      present,
      bytes: built.bytes ?? (present ? fs.statSync(file).size : 0),
      tags: row.tags ?? [],
      derived: true,
    });
  }
  return items;
}
