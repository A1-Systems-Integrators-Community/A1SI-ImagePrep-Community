// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** Words for the API's `reason_code` when it gave no `reason` text. */
const REASONS: Record<string, string> = {
  model_missing: 'the upscaling model is not installed',
  input_too_large: 'the image was too large for the model',
  model_failed: 'the model failed on this image',
};

/** The text as one sentence: no trailing space or stop of its own, then exactly one full stop. */
export function endSentence(text: string): string {
  return `${text.trim().replace(/[.!?:;,\s]+$/, '')}.`;
}

/**
 * The history line for an upscale step that fell back to Lanczos (`backend: "lanczos"` in its parameters), saying
 * why; null for any other step or for the model's own output.
 */
export function upscaleFallbackNote(
  parameters: Record<string, unknown> | null | undefined,
): string | null {
  if (!parameters || parameters.backend !== 'lanczos') return null;
  const reason = typeof parameters.reason === 'string' ? parameters.reason : null;
  const code = typeof parameters.reason_code === 'string' ? parameters.reason_code : null;
  const why = reason ?? (code ? REASONS[code] : undefined) ?? 'the AI upscaler could not be used';
  return `Enlarged with Lanczos instead of the AI upscaler: ${endSentence(why)}`;
}
