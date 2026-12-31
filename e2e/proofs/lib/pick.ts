// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Standard selections of library items, so scenarios say what they need ("six varied files") rather than which ids.
import type { LibItem, Library } from './library';

/** What the app should process: not an over-limit file, not a mislabeled one, not damaged (those belong to the S scenarios). */
const usable = (lib: Library, q: Parameters<Library['select']>[0]): LibItem[] => {
  const { limit, ...rest } = q;
  const items = lib.accepted(rest).filter((i) => !i.expect?.damaged);
  return limit ? items.slice(0, limit) : items;
};

const PHOTO_BUCKETS = ['landscape', 'urban', 'portrait', 'wildlife', 'flora', 'sky', 'transport', 'astro', 'statue'];

/** The same list without a library item twice (one import per item: a repeat would count as a duplicate image). */
export const unique = (items: LibItem[]): LibItem[] => items.filter((item, index) => items.findIndex((x) => x.id === item.id) === index);

/** The small lossless pictures (PNG, 768x512 or 512x768, untagged sRGB, made from federal photographs): the reference for pixel-exact proofs. */
export const lossless = (lib: Library, n: number): LibItem[] => usable(lib, { idPrefix: 'lossless-', limit: n });

/** Photographs from the featured-picture buckets, one bucket after another (so n files cover n subjects). */
export function photos(lib: Library, n: number, { maxMP }: { maxMP?: number } = {}): LibItem[] {
  const lists = PHOTO_BUCKETS.map((b) => usable(lib, { bucket: b, format: 'jpeg', maxMP }));
  const out: LibItem[] = [];
  for (let round = 0; out.length < n; round++) {
    let took = false;
    for (const list of lists) {
      if (list[round] && out.length < n) {
        out.push(list[round]!);
        took = true;
      }
    }
    if (!took) break;
  }
  return out;
}

export const social = (lib: Library, n: number, style?: string): LibItem[] => usable(lib, { idPrefix: style ? `social-${style}-` : 'social-', limit: n });
export const phone = (lib: Library, n: number): LibItem[] => unique([...usable(lib, { idPrefix: 'phone-iphone-p3-' }), ...usable(lib, { idPrefix: 'phone-pixel-' }), ...usable(lib, { bucket: ['phone-iphone', 'phone-pixel', 'phone-samsung'] })]).slice(0, n);
export const orientations = (lib: Library): LibItem[] => unique([...usable(lib, { idPrefix: 'orient-' }), ...usable(lib, { idPrefix: 'phone-portrait-o6-' })]);
export const fmt = (lib: Library, variant: string): LibItem[] => usable(lib, { idPrefix: `fmt-${variant}-` });

/** A batch like a real one: lossless, camera, phone, social, other formats; each kind in turn up to n files. */
export function mixed(lib: Library, n: number): LibItem[] {
  const groups: LibItem[][] = [
    lossless(lib, 40),
    photos(lib, 40),
    social(lib, 40),
    phone(lib, 20),
    usable(lib, { idPrefix: 'fmt-', derived: true }),
    usable(lib, { bucket: ['nasa', 'tiff', 'webp', 'png'] }),
  ];
  const out: LibItem[] = [];
  const seen = new Set<string>();
  for (let round = 0; out.length < n; round++) {
    let took = false;
    for (const g of groups) {
      const item = g[round];
      if (item && !seen.has(item.id) && out.length < n) {
        seen.add(item.id);
        out.push(item);
        took = true;
      }
    }
    if (!took) break;
  }
  return out;
}

/** Defect copies (noise, blur, dark...) with their clean reference, by defect name. */
export const defects = (lib: Library, kind: string): LibItem[] => usable(lib, { idPrefix: `defect-${kind}-` });
