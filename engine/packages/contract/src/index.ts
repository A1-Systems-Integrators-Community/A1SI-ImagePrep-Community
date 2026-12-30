// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/contract: the package's only public surface.
export * from './errors.js';
export * from './interfaces.js';
export * as routes from './routes.js';
export { errorCodes } from './generated/errors.js';
export type { ErrorCode, ErrorShape } from './generated/errors.js';
export { coerceBool, coerceInt, coerceChar, trimSpace, isUnicodeDigits } from './coerce.js';
export { UNICODE_DIGIT_RANGES } from './unicode-digits.js';
