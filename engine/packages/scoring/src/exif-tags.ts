// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What the EXIF test needs from a block: which known tags each IFD lists (not their values), whether the 1st IFD
// points at thumbnail bytes, and whether the block is a readable TIFF. Read by `exif`'s bounded reader, the one the
// upload and the stored shape use.
import { readExif, withoutHeaders } from '@imageprep/exif';

export { withoutHeaders };

export type IfdName = 'GPS' | '0th' | 'Exif' | '1st';

export interface ExifSummary {
  valid: boolean;
  /** The known tag ids each IFD lists. */
  tags: Partial<Record<IfdName, ReadonlySet<number>>>;
  hasThumbnail: boolean;
}

/** Reads a TIFF-structured EXIF block into a summary; never throws. */
export type ExifSummarizer = (block: Uint8Array) => ExifSummary;

export const LENS_MODEL = 42036;
export const LENS_SPECIFICATION = 42034;
export const COMPONENTS_CONFIGURATION = 37121;
export const FLASHPIX_VERSION = 40960;
export const FILE_SOURCE = 41728;

export const summarizeExif: ExifSummarizer = (data) => {
  const read = readExif(data);
  return { valid: read.valid, tags: read.tags, hasThumbnail: read.hasThumbnail };
};
