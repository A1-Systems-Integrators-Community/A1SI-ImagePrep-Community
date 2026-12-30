// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/storage: the package's only public surface.
export { createLibrary, TEMP_PREFIX } from './library.js';
export type { LibraryFiles, LibraryOptions, PutOptions } from './library.js';
export { StorageError, Refused, ZipError } from './errors.js';
export type { StorageCode, RefusedCode } from './errors.js';
export {
  appFolder,
  checkFreeSpace,
  insideDataDir,
  isDevicePath,
  isWithin,
  openRegularFile,
  FREE_SPACE_MARGIN,
} from './files.js';
export { ZipWriter, zipStream, writableSink, dosTime } from './zip-write.js';
export type { AddOptions, Sink, StreamEntry, ZipSource } from './zip-write.js';
export { readZip } from './zip-read.js';
export type { ReadZipOptions, ZipEntryInfo, ZipReader } from './zip-read.js';
export {
  takeBackup,
  takeAtStart,
  takeIfDue,
  restoreBackup,
  checkBackup,
  existingBackups,
  hasRestorable,
  newestAgeSeconds,
  backupsDir,
  BackupUnsound,
  BACKUP_DAMAGED,
  RestoreError,
  RestoreFailed,
  type RestoreCode,
  BACKUP_KEEP,
  BACKUP_KEEP_BEFORE_RESTORE,
  BACKUP_BEFORE_RESTORE,
  BACKUP_PREFIX,
  BACKUP_SUFFIX,
  BACKUP_START_MIN_AGE_S,
  BACKUP_DAILY_MIN_AGE_S,
} from './backup.js';
