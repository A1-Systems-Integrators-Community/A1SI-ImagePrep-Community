// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What a module adds to these tools: the exports of the `tools/contrib.mjs` in its folder, every one optional. It may import
 * manifest.mjs and http.mjs, and not this file.
 *
 *   toolsFor(entry)  for an entry or a bucket of its own manifests, what is done in another way, or undefined:
 *     name                    what `library.mjs status` calls it
 *     probe(file)             what `library.mjs` records of a file, such as its width and height
 *     isProbed(source)        whether that is there already
 *     note(source)            tags a source by what the probe found
 *     derive(entry, paths)    builds a derived file from `paths.source` at `paths.out`
 *     versions()              the tools it builds with, for lock.json
 *     credit(source)          `[text, address]` of the source, for one that has no title
 *     fields(bucket, file)    fields that `curate.mjs` gives a picked file
 *   groups        the names of its groups of scenarios, by the letter their ids start with
 *   fileTypes     by MIME type, `[extension, format]` of more files that `curate.mjs` may pick
 *   originTitles  by origin type, the headings of the attribution page
 *   plan(sources) the entries of its derived.json
 *   addSeeds(add) its seeds
 *   status()      prints more under `library.mjs status`
 *   commands(emit)  more commands of `library.mjs`
 *   sourcesTitle  the heading of the attribution page of its own sources
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONTRIB, MODULE, PROOFS } from './manifest.mjs';

export const contrib = MODULE ? await import(pathToFileURL(path.join(PROOFS, MODULE, CONTRIB)).href) : {};

export const toolsFor = (entry) => contrib.toolsFor?.(entry) ?? {};
