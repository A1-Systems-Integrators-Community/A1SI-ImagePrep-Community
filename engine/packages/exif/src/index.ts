// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/exif: the package's only public surface. The bounded EXIF reader and the stored shape, and the source orientation
// (EXIF, a PNG's raw profile, XMP).
export {
  readExif,
  withoutHeaders,
  headersLength,
  EMPTY_EXIF,
  MAX_ENTRIES,
  MAX_TEXT_BYTES,
  MAX_VALUES,
  type ExifRead,
  type LooseValue,
  type ReadIfd,
} from './reader.js';
export { storedExif, TEXT_MAX, type StoredValue } from './stored.js';
export {
  containerOf,
  exifBlock,
  fileExif,
  containerExif,
  ExifTooLarge,
  uploadExif,
  type UploadExif,
  EXIF_MAX_BYTES,
  type ContainerFormat,
} from './containers.js';
export { sourceOrientation } from './orientation.js';
export { TAGS, TYPE, TAG, type IfdName, type TagInfo } from './tags.js';
export { jpegMetadata, type JpegMetadata } from './jpeg.js';
export { pngMetadata, PNG_MAX_TEXT_CHUNK, type PngMetadata } from './png.js';
export { webpMetadata, type WebpMetadata } from './webp.js';
export { avifExif } from './avif.js';
// the containers' structure
export { isPng } from './png.js';
export { isWebp } from './webp.js';
export { Cursor, parseMeta, type Iloc, type Item } from './avif.js';
