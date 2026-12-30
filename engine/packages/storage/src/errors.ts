// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The package's errors. A message never names a path or a file name.
export type StorageCode = 'invalid_key' | 'not_found' | 'too_large' | 'insufficient_space' | 'io';

export class StorageError extends Error {
  readonly code: StorageCode;
  constructor(code: StorageCode, message: string = code) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

export type RefusedCode =
  | 'invalid_path'
  | 'not_found'
  | 'unreadable'
  | 'symlink'
  | 'directory'
  | 'not_regular'
  | 'inside_library'
  | 'changed';

/** A file the user named that is not taken in, with a fixed code (never a message with a path). */
export class Refused extends Error {
  readonly code: RefusedCode;
  constructor(code: RefusedCode) {
    super(code);
    this.name = 'Refused';
    this.code = code;
  }
}

export class ZipError extends Error {
  readonly code: 'invalid_archive';
  constructor() {
    super('invalid_archive');
    this.name = 'ZipError';
    this.code = 'invalid_archive';
  }
}
