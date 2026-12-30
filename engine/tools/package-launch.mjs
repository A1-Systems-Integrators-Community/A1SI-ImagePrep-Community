// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Starts the REAL packaged app and waits for its shell to report that the Node sidecar is ready and that it served the
// built UI.
//
//   node tools/package-launch.mjs <app executable> [--ui <resources/ui/index.html>] [--timeout 120]
//
// The packaged shell logs `[shell] sidecar starting|ready|failed|stopped` and `[shell] ui loaded: "<title>"` to stderr
// (no token, secret or port; the title is the only page content), so a launch from a terminal can see both come up. With
// `--ui` the title must be the one of that built index.html: the `app://imageprep/` handler served the real UI, not an
// error page. After READY the app is ended the hard way (the shell gets no chance to stop its sidecar), and the check is
// that the sidecar goes away on its own because its stdin closed: no stray `sidecar.mjs` process outlives the shell.
//
// **A throwaway `--user-data-dir`** holds the profile (database, library, `profile-secrets.bin`), so a local run never
// touches a real profile. What it cannot move is the OS keychain entry safeStorage keeps for the app by name (macOS: one
// item, "<the app's name> Safe Storage", in the login keychain; Linux: the Secret Service collection): a local run on a
// machine with the app installed shares that, so run it in CI or on a machine without the app.
//
// Needs a display (Linux: xvfb) and a keychain (Linux: a Secret Service such as gnome-keyring; the shell refuses
// plaintext storage and says so). Exit 0 only for READY, the UI and a clean exit of the sidecar.
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Pids of processes whose command line names the engine's sidecar bundle. */
export function sidecarPids(platform = process.platform) {
  if (platform === 'win32') {
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*engine*dist*sidecar[.]mjs*' -and $_.ProcessId -ne $PID } | ForEach-Object { $_.ProcessId }",
      ],
      { encoding: 'utf8' },
    );
    return out.split(/\s+/).filter(Boolean).map(Number);
  }
  const out = execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' });
  return out
    .split('\n')
    .filter((line) => /engine\/dist\/sidecar\.mjs/.test(line))
    .map((line) => Number(line.trim().split(/\s+/)[0]));
}

/** The `<title>` of a built index.html, or null. */
export function indexTitle(indexHtml) {
  const match = /<title>([^<]*)<\/title>/i.exec(fs.readFileSync(indexHtml, 'utf8'));
  return match ? match[1].trim() : null;
}

/**
 * A packaged Linux app shows its terms on first launch and starts nothing until they are agreed
 * (desktop/src/terms.ts): the throwaway profile has seen the text the package carries.
 */
export function passTerms(executable, userData, platform = process.platform) {
  if (platform !== 'linux') return;
  const terms = path.join(path.dirname(executable), 'resources', 'terms.txt');
  if (!fs.existsSync(terms)) return;
  const sha256 = createHash('sha256').update(fs.readFileSync(terms, 'utf8'), 'utf8').digest('hex');
  const record = { sha256, acceptedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(userData, 'terms-accepted.json'), JSON.stringify(record));
}

export async function launch(executable, { timeoutSeconds = 120, uiTitle = null } = {}) {
  const before = new Set(sidecarPids());
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-launch-'));
  passTerms(executable, userData);
  const child = spawn(executable, [`--user-data-dir=${userData}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
  });
  let log = '';
  const state = { ready: false, failed: false, ui: false };
  const onData = (chunk) => {
    log += chunk;
    if (log.includes('[shell] sidecar ready')) state.ready = true;
    if (log.includes('[shell] sidecar failed')) state.failed = true;
    const loaded = [...log.matchAll(/\[shell\] ui loaded: ("(?:[^"\\]|\\.)*")/g)].map((m) =>
      JSON.parse(m[1]),
    );
    state.ui = loaded.some((title) => (uiTitle === null ? title !== '' : title === uiTitle));
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  const exited = new Promise((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal })),
  );
  const deadline = Date.now() + timeoutSeconds * 1000;
  let ended = null;
  exited.then((result) => (ended = result));
  while (!(state.ready && state.ui) && !state.failed && !ended && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 250));
  const result = {
    ready: state.ready,
    ui: state.ui,
    log: log.split('\n').slice(-30).join('\n'),
    exit: ended,
  };
  const mine = () => sidecarPids().filter((pid) => !before.has(pid));
  result.sidecars = mine().length;
  child.kill('SIGKILL');
  await exited;
  // The sidecar ends because its stdin closed with the shell.
  for (let i = 0; i < 60 && mine().length; i++)
    await new Promise((resolve) => setTimeout(resolve, 500));
  result.leftBehind = mine();
  for (const pid of result.leftBehind) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
  fs.rmSync(userData, { recursive: true, force: true });
  return result;
}

/** Prints the verdicts; returns how many failed. */
export function report(result, log = console.log) {
  const verdicts = [
    [result.ready, 'the packaged app reports its sidecar ready'],
    [
      result.ui,
      "its app:// handler served the built UI (the page title is the built index.html's)",
    ],
    [result.sidecars === 1, `one sidecar process is running (${result.sidecars})`],
    [
      result.leftBehind.length === 0,
      `the sidecar ends on its own when the shell dies (${result.leftBehind.length} left)`,
    ],
  ];
  for (const [ok, what] of verdicts) log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  const failed = verdicts.filter(([ok]) => !ok).length;
  if (failed) log(`--- app output ---\n${result.log}`);
  return failed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const ui = value('--ui');
  const result = await launch(args[0], {
    timeoutSeconds: value('--timeout') ? Number(value('--timeout')) : 120,
    uiTitle: ui ? indexTitle(ui) : null,
  });
  process.exit(report(result) === 0 ? 0 : 1);
}
