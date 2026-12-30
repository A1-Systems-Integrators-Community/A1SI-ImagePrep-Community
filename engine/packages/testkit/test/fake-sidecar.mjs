// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A stand-in sidecar for the testkit's own tests. Shell mode: reads the handshake line, checks it, serves on a random
// port, prints READY, exits when stdin ends. Development test mode (--dev-test-port): no handshake, the launch token
// from IMAGEPREP_LAUNCH_TOKEN_FILE, exits on SIGTERM. FAKE_MODE: ok | die | silent | stubborn (ignores SIGTERM and EOF).
import fs from 'node:fs';
import http from 'node:http';
import readline from 'node:readline';

const mode = process.env.FAKE_MODE ?? 'ok';
const testPortAt = process.argv.indexOf('--dev-test-port');
if (mode === 'die') {
  console.error('boom: refusing to start');
  process.exit(3);
}
if (mode === 'stubborn') process.on('SIGTERM', () => undefined);

function serve(port, info) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ...info,
        data: process.env.IMAGEPREP_DATA_DIR ? 'set' : 'unset',
        env: 'ONLY_IN_THE_PARENT' in process.env,
      }),
    );
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`READY ${JSON.stringify({ port: server.address().port })}`);
  });
}

if (testPortAt >= 0) {
  const token = fs.readFileSync(process.env.IMAGEPREP_LAUNCH_TOKEN_FILE, 'utf8').trim();
  if (process.env.IMAGEPREP_ENV !== 'development' || token.length < 32) process.exit(2);
  if (mode !== 'silent')
    serve(Number(process.argv[testPortAt + 1]), {
      mode: 'dev-test',
      tokenChars: token.length,
      args: process.argv.slice(2, testPortAt),
    });
  if (mode === 'stubborn') setInterval(() => undefined, 1000);
} else {
  const rl = readline.createInterface({ input: process.stdin });
  rl.once('line', (line) => {
    const handshake = JSON.parse(line);
    const fields = Object.keys(handshake).sort().join(',');
    if (fields !== 'allowed_origin,install_dir,launch_token,main_token,secrets') {
      console.error(`bad handshake fields: ${fields}`);
      process.exit(2);
    }
    if (mode === 'silent') return;
    serve(0, {
      mode: 'shell',
      origin: handshake.allowed_origin,
      secrets: Object.keys(handshake.secrets),
      args: process.argv.slice(2),
    });
  });
  rl.on('close', () => {
    if (mode !== 'stubborn') process.exit(0);
    setInterval(() => undefined, 1000);
  });
}
