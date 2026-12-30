// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

export interface Machine {
  readonly platform: NodeJS.Platform;
  /** The user may read and write everything, so a test of file rights says nothing. */
  readonly root: boolean;
  /** Test files at once, in the engine's tests. */
  readonly workers: number;
  /** How many times longer a time limit is than on the machine they were written on. */
  readonly slower: number;
  /** Whether the tests that need over a gigabyte of memory run. */
  readonly large: boolean;
  /** What the upscale has to find here; null: it runs on the processor. */
  readonly accelerator: 'coreml' | 'dml' | null;
}
export interface Computer {
  platform: NodeJS.Platform;
  arch: string;
  cores: number;
  memory: number;
  root?: boolean;
}
export function machineFor(
  computer: Computer,
  env?: Readonly<Record<string, string | undefined>>,
): Machine;
export const machine: Machine;
export function limit(ms: number): number;
export function describeMachine(m?: Machine): string;
