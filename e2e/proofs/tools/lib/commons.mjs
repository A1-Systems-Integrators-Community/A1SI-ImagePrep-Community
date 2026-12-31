// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Wikimedia Commons through its public API: the files of a category with their size, license, author and hash.
import { getJson } from './http.mjs';

const API = 'https://commons.wikimedia.org/w/api.php';

const query = (params) => getJson(`${API}?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`);

/** The text of a piece of HTML, on one line. */
export const strip = (html) =>
  String(html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    // Commons metadata is typed by people: no control, format or direction-override character (a bidi mark in an author's name
    // would be committed with the manifest, and a test refuses such characters in every tracked file).
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** A page of imageinfo, flattened. */
function flatten(page) {
  const info = page.imageinfo?.[0];
  if (!info) return null;
  const meta = info.extmetadata ?? {};
  const value = (key) => strip(meta[key]?.value);
  return {
    title: page.title,
    pageUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
    url: info.url,
    mime: info.mime,
    width: info.width,
    height: info.height,
    bytes: info.size,
    sha1: info.sha1,
    timestamp: info.timestamp,
    license: value('LicenseShortName'),
    licenseUrl: value('LicenseUrl'),
    author: value('Artist') || value('Credit'),
    nonFree: value('NonFree') === 'true',
    restrictions: value('Restrictions'),
    attributionRequired: value('AttributionRequired'),
    description: value('ImageDescription').slice(0, 240),
    dateTaken: value('DateTimeOriginal'),
  };
}

const IMAGEINFO = {
  prop: 'imageinfo',
  iiprop: 'url|size|mime|sha1|timestamp|extmetadata',
  iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|Credit|ImageDescription|NonFree|Restrictions|AttributionRequired|DateTimeOriginal',
};

/** The files directly in `category` (a title such as "Category:Featured pictures of bridges"), up to `limit`. */
export async function categoryFiles(category, limit = 200) {
  const out = [];
  let cont = {};
  while (out.length < limit) {
    const j = await query({
      action: 'query',
      generator: 'categorymembers',
      gcmtitle: category,
      gcmtype: 'file',
      gcmlimit: '50',
      ...IMAGEINFO,
      ...cont,
    });
    for (const page of j.query?.pages ?? []) {
      const flat = flatten(page);
      if (flat) out.push(flat);
    }
    if (!j.continue) break;
    cont = j.continue;
  }
  return out;
}

/** Files of one MIME type from the whole of Commons (newest first), between two sizes in bytes. */
export async function filesOfType(mime, { minBytes = 0, maxBytes = 50_000_000, limit = 150, from } = {}) {
  const out = [];
  let cont = from ? { gaicontinue: from } : {};
  while (out.length < limit) {
    const j = await query({
      action: 'query',
      generator: 'allimages',
      gaimime: mime,
      gaisort: 'timestamp',
      gaidir: 'descending',
      gaiminsize: String(minBytes),
      gaimaxsize: String(maxBytes),
      gailimit: '50',
      ...IMAGEINFO,
      ...cont,
    });
    for (const page of j.query?.pages ?? []) {
      const flat = flatten(page);
      if (flat) out.push(flat);
    }
    if (!j.continue) break;
    cont = j.continue;
  }
  return out;
}

/** The licenses a library entry may carry: free to use, copy and modify for testing. */
export const FREE_LICENSE = /^(public domain|pd[- ]|cc0|cc[- ]by(?!-nc)|cc[- ]by-sa|attribution|gfdl|no restrictions|copyrighted free use)/i;

export const usable = (file) =>
  !file.nonFree && FREE_LICENSE.test(file.license) && !/nc|nd\b/i.test(file.license.replace(/\bsa\b/i, ''));
