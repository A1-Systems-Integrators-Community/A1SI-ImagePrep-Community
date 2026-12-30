// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The second half of `npm run smoke`, with the switches a packaged app starts with: nothing leaves the window over
 * WebRTC, no name resolves, the API still answers, and a second start ends and raises the first one's window.
 * A separate process because `smoke-main.ts` needs loopback open. Exits 1 on any failure.
 */
import './quiet';
import { app, BrowserWindow, session } from 'electron';
import { execFile } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Dialogs } from '../../src/bridge/handlers';
import { holdSingleInstance } from '../../src/instance';
import { offlineSwitches } from '../../src/policy/offline';
import { registerAppScheme, startShell } from '../../src/shell';
import { nodeSidecar } from '../../src/sidecar/command';

const results: { check: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => results.push({ check: name, ok });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (condition: () => boolean, ms = 15000) => {
  for (let i = 0; i < ms / 50 && !condition(); i += 1) await sleep(50);
  return condition();
};

const stubSidecar = () => {
  const node = process.env['npm_node_execpath'] ?? 'node';
  return nodeSidecar(
    path.resolve(node),
    path.resolve(__dirname, '../../../test/stub-sidecar/stub-sidecar.mjs'),
    [],
  );
};

const none = () => new Promise<never>(() => {});
const dialogs: Dialogs = {
  pickImages: none,
  pickFolder: none,
  pickFile: none,
  confirmDrop: none,
  pickExportTarget: none,
  pickLibraryFile: none,
  pickSaveTarget: none,
  pickBackup: none,
  confirmRestore: none,
  restoreDone: none,
  engineFailed: none,
  pageFailed: none,
  pageStuck: none,
  confirmLibrary: none,
  openFailed: none,
};

/**
 * Every way a page can make WebRTC connect: STUN (UDP), TURN over TCP and TLS, a peer's passive TCP and UDP
 * candidates, and the constructor of a new frame. Returns what arrived at this machine's listeners. The named servers
 * are under `.invalid`, so nothing is sent anywhere even unprotected.
 */
async function webRtc(window: BrowserWindow) {
  const reached = new Set<string>();
  const udp = createSocket('udp4');
  udp.on('message', () => reached.add('udp'));
  await new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', resolve));
  const tcp = createServer((socket) => {
    reached.add('tcp');
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve));
  const udpPort = udp.address().port;
  const tcpPort = (tcp.address() as AddressInfo).port;
  const candidates = (await window.webContents.executeJavaScript(`(async () => {
    const found = [];
    const wait = () => new Promise((resolve) => setTimeout(resolve, 3000));
    const frame = document.body.appendChild(document.createElement('iframe'));
    const open = async (Connection, iceServers) => {
      const connection = new Connection({ iceServers });
      connection.onicecandidate = (event) => event.candidate && found.push(event.candidate.candidate);
      connection.createDataChannel('d');
      await connection.setLocalDescription(await connection.createOffer());
      return connection;
    };
    const turn = (url) => ({ urls: url, username: 'u', credential: 'c' });
    for (const host of ['127.0.0.1', 'smoke.invalid']) {
      await open(RTCPeerConnection, [
        { urls: 'stun:' + host + ':${udpPort}' },
        turn('turn:' + host + ':${tcpPort}?transport=tcp'),
        turn('turns:' + host + ':${tcpPort}?transport=tcp'),
      ]);
    }
    await open(frame.contentWindow.RTCPeerConnection, [turn('turn:127.0.0.1:${tcpPort}?transport=tcp')]);
    for (const candidate of [
      'candidate:1 1 tcp 2105458943 127.0.0.1 ${tcpPort} typ host tcptype passive',
      'candidate:1 1 udp 2122260223 127.0.0.1 ${udpPort} typ host',
    ]) {
      const offerer = await open(RTCPeerConnection, []);
      const peer = new RTCPeerConnection();
      await peer.setRemoteDescription(offerer.localDescription);
      await peer.setLocalDescription(await peer.createAnswer());
      await offerer.setRemoteDescription(peer.localDescription);
      await offerer.addIceCandidate({ candidate, sdpMid: '0', sdpMLineIndex: 0 });
    }
    await wait();
    return found;
  })()`)) as string[];
  const close = () => {
    udp.close();
    tcp.close();
  };
  return { reached, candidates, tcpPort, close };
}

/** The same script with nothing held back does arrive, so the checks below are not passing because it stopped working. */
async function control(): Promise<boolean> {
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await window.loadURL('data:text/html,<!doctype html><title>control</title>');
  const { reached, candidates, close } = await webRtc(window);
  close();
  return reached.has('udp') && reached.has('tcp') && candidates.length > 0;
}

async function webRtcChecks(window: BrowserWindow): Promise<void> {
  const { reached, candidates, tcpPort, close } = await webRtc(window);
  check('WebRTC gathers no address of this machine', candidates.length === 0);
  check('WebRTC sends no UDP', !reached.has('udp'));
  check('WebRTC opens no TCP connection, to a TURN server or a peer', !reached.has('tcp'));
  const probe = await session
    .fromPartition('probe')
    // The listener accepts and never answers: without the proxy this would wait for ever
    .fetch(`http://127.0.0.1:${tcpPort}/`, { signal: AbortSignal.timeout(3000) })
    .then(() => 'answered')
    .catch((error: Error) => error.message);
  check('Chromium reaches no port of this machine', probe.includes('ERR_PROXY_CONNECTION_FAILED'));
  close();
  // WebRTC's own lookups go through the same resolver, and fail under the same rules
  const resolved = await session.defaultSession
    .resolveHost('example.com')
    .then(() => 'resolved')
    .catch((error: Error) => error.message);
  check('no name resolves', resolved.includes('ERR_NAME_NOT_RESOLVED'));
}

/** This file again in its own process; its exit code. */
function spawnSelf(argument: string): Promise<number | null> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [__filename, argument]);
    const timer = setTimeout(() => child.kill(), 30000);
    child.on('exit', (status) => {
      clearTimeout(timer);
      resolve(status);
    });
  });
}

/** What the second start hands over, and what the first heard. */
const GIVEN = '/a/Holiday – 日本.imageprep';
const heard: unknown[] = [];

/** A second process on the same data folder ends at once, and the first brings its window forward. */
async function instanceChecks(window: BrowserWindow): Promise<void> {
  window.hide();
  const code = await spawnSelf(`--second=${app.getPath('userData')}`);
  check('a second start ends, told that another holds the lock', code === 3);
  check('and the first shows its window again', await until(() => window.isVisible()));
  check('and hears of the library file it was given', await until(() => heard[0] === GIVEN));
}

async function first(): Promise<void> {
  const uiRoot = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-ui-'));
  writeFileSync(path.join(uiRoot, 'index.html'), '<!doctype html><title>smoke</title>');
  const shell = startShell(
    {
      mode: 'desktop',
      uiRoot,
      dataDir: mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-data-')),
      installDir: path.join(tmpdir(), 'imageprep-smoke-shared'),
      appFolder: tmpdir(),
      sidecar: stubSidecar(),
    },
    { devTools: false, dialogs },
  );
  await until(() => !!shell.supervisor.session);
  await sleep(500);
  await until(() => !shell.window.webContents.isLoading());
  check(
    'the API still answers the page',
    (await shell.window.webContents.executeJavaScript(
      `fetch('/api/v1/data').then((r) => r.json()).then((a) => a.token_matches)`,
    )) === true,
  );
  await webRtcChecks(shell.window);
  check(
    'the same script, unprotected, gathers addresses and reaches both listeners',
    (await spawnSelf('--control')) === 0,
  );
  await instanceChecks(shell.window);
  await shell.stop();
  shell.window.destroy();
}

const second = process.argv.find((arg) => arg.startsWith('--second='));
if (second) {
  app.setPath('userData', second.slice('--second='.length));
  const start = { window: () => undefined, open: GIVEN, heard: () => {} };
  app.exit(holdSingleInstance(app, start) ? 0 : 3);
} else if (process.argv.includes('--control')) {
  app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-control-')));
  setTimeout(() => app.exit(2), 25000);
  app.whenReady().then(async () => app.exit((await control()) ? 0 : 1));
} else {
  registerAppScheme();
  app.enableSandbox();
  for (const [name, value] of offlineSwitches(false)) app.commandLine.appendSwitch(name, value);
  app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-offline-')));
  app.on('window-all-closed', () => {});
  setTimeout(() => app.exit(2), 120000);
  const window = () => BrowserWindow.getAllWindows()[0];
  if (!holdSingleInstance(app, { window, open: null, heard: (file) => heard.push(file) }))
    app.exit(2);
  app.whenReady().then(async () => {
    try {
      await first();
    } catch (error) {
      check(`threw: ${(error as Error).message}`, false);
    }
    for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.check}`);
    app.exit(results.length > 0 && results.every((r) => r.ok) ? 0 : 1);
  });
}
