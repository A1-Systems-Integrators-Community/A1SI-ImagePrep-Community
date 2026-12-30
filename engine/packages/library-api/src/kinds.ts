// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The type of an original, decided by the extension of its stored name. JPEG, PNG, WebP, AVIF and TIFF are the library's own
// (`sniffType` reads the bytes); a module may take in another, whose file is never opened in the API.

/** A kind of original a module takes in. */
export interface FileKind {
  /** The extensions of its files, lower case with the dot; no other kind has one of them. */
  readonly extensions: ReadonlySet<string>;
  /** Its files' stored content type; no other kind has it. */
  readonly contentType: string;
  readonly maxFileSize: number;
  /** Whether `head` (the first `HEAD_LENGTH` bytes) is how the format of `name`'s extension starts. It may refuse the file
   *  for a reason of its own: an `HttpError`. */
  matches(name: string, head: Uint8Array): boolean;
  /** The refusal of a file whose first bytes are not. */
  readonly mismatch: string;
  /** Why such a file has no score. */
  readonly notScored: string;
  /** What a request for the original in the page is told (415): no browser draws it. */
  readonly notShown: { readonly code: string; readonly detail: string };
}

/** How many leading bytes `FileKind.matches` is handed. */
export const HEAD_LENGTH = 16;

/** `os.path.splitext(name)[1].lower()`: the text from the last dot of the last path part, unless only dots precede it. */
export function extensionOf(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || /^\.*$/.test(base.slice(0, dot))) return '';
  return base.slice(dot).toLowerCase();
}

/** The module's kind a stored name is of; undefined for the library's own types. */
export function kindOf<K extends Pick<FileKind, 'extensions'>>(
  kinds: readonly K[],
  name: string,
): K | undefined {
  const extension = extensionOf(name);
  return kinds.find((kind) => kind.extensions.has(extension));
}
