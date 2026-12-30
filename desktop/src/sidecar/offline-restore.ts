// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Restore with the engine stopped: the sidecar's `--restore` mode (`engine/.../sidecar/src/restore-mode.ts`). It gets
 * the backup's file name on stdin and nothing else (no token, no secret), and ends with 0 once the database is replaced.
 */
import { spawn } from 'node:child_process';
import { sidecarEnv, sidecarFolder, type SidecarCommand } from './command';

/** Far above any real restore: only a child that hangs is ended, and the restore is safe to cut at any point. */
export const RESTORE_TIMEOUT_MS = 10 * 60 * 1000;

/** The restore's exit code; null when the sidecar did not start or had to be ended. */
export function runOfflineRestore(
  command: SidecarCommand,
  backupName: string,
  log: (line: string) => void,
  timeoutMs = RESTORE_TIMEOUT_MS,
): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(command.executable, [...command.args, '--restore'], {
      cwd: sidecarFolder(command),
      env: sidecarEnv(process.env),
      stdio: 'pipe',
      windowsHide: true,
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const end = (code: number | null) => {
      clearTimeout(timer);
      resolve(code);
    };
    child.on('error', (error) => {
      log(`sidecar did not start: ${error.message}`);
      end(null);
    });
    child.on('close', (code) => end(code));
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4096);
    });
    child.stderr.on('end', () => {
      for (const line of stderr.split('\n')) if (line) log(line);
    });
    child.stdout.resume();
    // A sidecar that ends before reading leaves a broken pipe; its exit is the answer.
    child.stdin.on('error', () => {});
    child.stdin.end(`${JSON.stringify({ backup: backupName })}\n`);
  });
}
