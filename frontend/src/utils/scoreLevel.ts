// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** How much of what is typical of a generated image a score (0 to 1), or one of its tests, stands for. */
export type ScoreLevel = 'few' | 'some' | 'many';

export function scoreLevel(score: number): ScoreLevel {
  if (score < 0.3) return 'few';
  return score <= 0.6 ? 'some' : 'many';
}
