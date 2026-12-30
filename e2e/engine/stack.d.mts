// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

export const TOKEN_FILE: string;
export const PORTS: { ts: number; stub: number };
export function engineCommand(
  engine: string,
  dataDir: string,
  env?: NodeJS.ProcessEnv,
): { port: number; command: string; args: string[]; env: NodeJS.ProcessEnv };
