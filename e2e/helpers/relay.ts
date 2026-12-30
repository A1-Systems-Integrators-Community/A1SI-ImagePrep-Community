// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The shell's code asks its engine on a private socket (a pipe on Windows); the suite's engine has a loopback port. This
 * is the one in front of the other, in Playwright's process: a request goes on as it came, but for the `Host`, which each
 * end takes only its own.
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { STACK } from './stack';

let started: Promise<string> | null = null;

/** The socket's path; made once a process. */
export function engineSocket(): Promise<string> {
  started ??= new Promise((resolve, reject) => {
    const target = new URL(STACK.backendUrl);
    const server = http.createServer((from, to) => {
      const on = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          method: from.method,
          path: from.url,
          headers: { ...from.headers, host: target.host },
          agent: false,
        },
        (answer) => {
          to.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(to);
        },
      );
      on.on('error', () => to.destroy());
      to.on('close', () => on.destroy());
      from.pipe(on);
    });
    const name = randomBytes(8).toString('hex');
    const socket =
      process.platform === 'win32' ? `\\\\.\\pipe\\imageprep-e2e-${name}` : path.join(os.tmpdir(), `ip-e2e-${name}`);
    server.once('error', reject);
    server.listen(socket, () => {
      server.unref();
      if (process.platform !== 'win32') {
        fs.chmodSync(socket, 0o600);
        process.once('exit', () => fs.rmSync(socket, { force: true }));
      }
      resolve(socket);
    });
  });
  return started;
}
