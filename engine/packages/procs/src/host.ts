// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The host side: spawn a worker child (a Node process, not a thread), talk JSON lines, enforce the hard deadline.
 *
 * The child gets a cleared environment (its own private temp folder only), a private working folder, and the host's
 * pipe; it ends itself on the budget, the memory cap, or the host's death (`child.ts`, `watchdog.ts`). The host
 * `SIGKILL`s it (`taskkill /T /F` on Windows) at the deadline, `budgetMs + graceMs`, if it is still there.
 *
 * **The protocol is on fd 3**, not stdout: a native library that prints to fd 1 (GLib's default log handler does)
 * cannot forge a reply. stdout and stderr are read only as diagnostics, bounded, and never believed.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { Socket } from 'node:net';
import {
  decodeWorker,
  encode,
  LineReader,
  ProtocolError,
  type HostMessage,
  type WorkerMessage,
} from './protocol.js';
import { PROFILES, permissionArgs, realPath, type Profile, type ProfileName } from './profiles.js';
import { awake, type AwakeTimeout } from './awake.js';
import { checkLimit } from './limits.js';
import { WATCHDOG_PREFIX } from './watchdog.js';
import { makeSafeWorkDir, removeWorkDir, removeWorkDirSoon } from './workdir.js';

export type ProcFailure =
  | 'budget'
  | 'memory'
  | 'parent'
  | 'deadline'
  | 'startup'
  | 'crashed'
  | 'protocol'
  | 'failed'
  | 'aborted';

export class ProcError extends Error {
  constructor(
    readonly kind: ProcFailure,
    message: string,
    /** The refusal code a worker sent with its error (`too_many_pixels`), when it sent a valid one. */
    readonly code?: string,
  ) {
    super(message);
  }
}

export interface WorkerOptions {
  /** The worker entry: a bundled `.mjs` that calls `serveWorker`. */
  entry: string;
  /** The Node binary; defaults to this process's own. */
  node?: string;
  /** What the worker may do (`profiles.ts`); default `parse`, the strictest. */
  profile?: ProfileName;
  /** Overrides of the profile, for a kind that needs one more thing (sharp in a `parse` worker). */
  allow?: Partial<Pick<Profile, 'addons' | 'childProcess'>>;
  /** Read-only paths beyond the entry and the folder: natives' `node_modules`, a models folder. */
  readPaths?: readonly string[];
  /** A folder the caller made (`makeWorkDir`): the worker works in it and it is NOT removed. Default: its own. */
  folder?: string;
  execArgv?: readonly string[];
  /** The worker ends itself after this long (its own clock, from `init`). */
  budgetMs: number;
  rssCapBytes: number;
  /** The host kills the child this long after the budget if it is still there. */
  graceMs?: number;
  /**
   * A separate limit for the start: the host's budget timer then begins at the worker's `ready` (as the worker's own
   * watchdog does), and a worker not ready in this time is killed as `startup`. Without it the host's timer counts
   * from the spawn.
   */
  startTimeoutMs?: number;
  /** Where the private folder is made: the app's data folder, not `/tmp`; default the OS temp folder. */
  tempRoot?: string;
  /**
   * The engine's fontconfig configuration (`pixels`' `fontconfigXml`, given its cache folder) for a worker that draws
   * text. The host writes it to `<folder>/fontconfig/fonts.conf` and starts the worker with `FONTCONFIG_FILE` naming
   * it: fontconfig reads its environment once, from what the process started with (on Windows the C runtime's copy,
   * which `process.env` cannot change), so the spawner is the only place that can set it on every OS.
   */
  fontconfigXml?: (cacheDir: string) => string;
  /**
   * A worker serves ONE request unless this is set: a second `call` is refused, so a worker that has parsed one
   * file (or organization's) bytes never sees another's. Only a test of the protocol itself sets it.
   */
  reuse?: boolean;
  /** For tests: what ends the tree when the host kills (default `killTree`). */
  killer?: (pid: number) => void;
  /** A worker that sends more lines than this in one second is killed (a flood stalls the host's loop). */
  maxMessagesPerSecond?: number;
  /** A worker that sends more messages than this for one call is killed. */
  maxMessagesPerCall?: number;
  /** Bytes a worker may send per second, and per call (8 MiB, a result is at most 1 MiB). */
  maxBytesPerSecond?: number;
  maxBytesPerCall?: number;
}

/** The folder inside a worker's folder that holds its fontconfig file and cache. */
export const FONTCONFIG_DIR = 'fontconfig';

/** Writes the configuration as `<folder>/fontconfig/fonts.conf` (new, owner-only) and returns its path. */
function writeFontconfig(folder: string, xml: (cacheDir: string) => string): string {
  const dir = path.join(folder, FONTCONFIG_DIR);
  mkdirSync(dir, { mode: 0o700 });
  const file = path.join(dir, 'fonts.conf');
  writeFileSync(file, xml(dir), { flag: 'wx', mode: 0o600 });
  return file;
}

export interface ExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  reason: ProcFailure | 'exited';
}

/** Ends the child and anything it started: the process group on POSIX, `taskkill /T /F` on Windows. */
export function killTree(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  options: {
    groupOnly?: boolean;
    /** For tests: what sends the signal (default `process.kill`), so a guard regression cannot reach `kill(-1)`. */
    kill?: (pid: number, signal: NodeJS.Signals) => void;
    /** For tests: what starts `taskkill` on Windows. */
    spawn?: typeof spawn;
  } = {},
): void {
  // 0 and 1 mean "this group" and "everything" to kill(2): never a pid the child could be, never passed through.
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  if (platform === 'win32') {
    (options.spawn ?? spawn)(
      path.join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/pid', String(pid), '/T', '/F'],
      {
        stdio: 'ignore',
        windowsHide: true,
      },
    ).on('error', () => {});
    return;
  }
  for (const target of options.groupOnly ? [-pid] : [-pid, pid]) {
    try {
      (options.kill ?? process.kill)(target, 'SIGKILL');
      return;
    } catch {
      // not a group leader, or gone
    }
  }
}

interface Call {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: (value: unknown) => void;
  /** Messages and bytes received since the call began. */
  seen: number;
  startBytes: number;
}

/** A progress line is small: a fraction or a few numbers. */
const MAX_PROGRESS_LINE = 4096;
const PROGRESS_PREFIX = '{"type":"progress"';

export class WorkerProcess {
  readonly pid: number;
  /** The private folder: the child's working directory and temp folder; removed when it exits unless the caller's. */
  readonly folder: string;
  private readonly ownsFolder: boolean;
  readonly exited: Promise<ExitInfo>;
  private readonly child: ChildProcess;
  private readonly channel: Socket;
  private readonly calls = new Map<number, Call>();
  private nextId = 1;
  private started = 0;
  private killedByHost = false;
  /** The child has gone and been reaped: nothing is written to it or parsed from it any more. */
  private gone = false;
  /**
   * The OS has reaped the child (`exit`): its pid may already belong to someone else. Set before anything else in the
   * exit handler; `kill()` does nothing from then on (`gone` follows up to 500 ms later, once the pipes are read).
   */
  private reaped = false;
  private readonly nonce = randomBytes(16).toString('hex');
  private windowStart = 0;
  private windowCount = 0;
  private windowBytes = 0;
  private received = 0;
  private readonly maxPerSecond: number;
  private readonly maxPerCall: number;
  private readonly maxBytesPerSecond: number;
  private readonly maxBytesPerCall: number;
  private readonly reuse: boolean;
  private readonly killer: (pid: number) => void;
  private protocolFailure = false;
  /** The watchdog's verdict, taken from the nonce-bearing line wherever it falls in a flood of stderr. */
  private verdict: ProcFailure | null = null;
  private stderrWindow = '';
  private deadline!: AwakeTimeout;
  /** The budget to arm at `ready`; null once armed, or when the timer already counts from the spawn. */
  private budgetAtReady: number | null = null;
  private startFailed = false;
  readonly ready: Promise<void>;

  constructor(options: WorkerOptions) {
    checkLimit('budgetMs', options.budgetMs);
    if (options.startTimeoutMs !== undefined) checkLimit('startTimeoutMs', options.startTimeoutMs);
    checkLimit('rssCapBytes', options.rssCapBytes);
    this.ownsFolder = !options.folder;
    this.reuse = options.reuse === true;
    this.killer = options.killer ?? ((pid) => killTree(pid));
    this.maxPerSecond = options.maxMessagesPerSecond ?? 200;
    this.maxPerCall = options.maxMessagesPerCall ?? 10_000;
    this.maxBytesPerSecond = options.maxBytesPerSecond ?? 8 * 2 ** 20;
    this.maxBytesPerCall = options.maxBytesPerCall ?? 8 * 2 ** 20;
    // The real path: Node's permission model matches the path a worker uses against it (`/var` is a link on macOS).
    this.folder = realPath(options.folder ?? this.makeFolder(options.tempRoot));
    let child: ChildProcess;
    try {
      const profile: Profile = { ...PROFILES[options.profile ?? 'parse'], ...options.allow };
      const env: Record<string, string> = {
        TMPDIR: this.folder,
        TEMP: this.folder,
        TMP: this.folder,
        // libvips refuses its loaders that are not safe for untrusted input (sharp loads libvips in pipeline and parse
        // workers). Set for every worker: it costs a kind that never loads libvips nothing.
        VIPS_BLOCK_UNTRUSTED: '1',
        // ONNX Runtime's builds send usage data to their maker unless this says no, and the app makes no network calls.
        // Set for every worker, for the same reason.
        ORT_DISABLE_TELEMETRY: '1',
      };
      // Winsock and Node's own start-up need it on Windows; nothing else of the user's environment is passed.
      if (process.platform === 'win32' && process.env.SYSTEMROOT)
        env.SYSTEMROOT = process.env.SYSTEMROOT;
      if (options.fontconfigXml) {
        env.FONTCONFIG_FILE = writeFontconfig(this.folder, options.fontconfigXml);
        // Pango's fontconfig font map: on macOS the default is CoreText, which ignores both the configuration and the
        // bundled font file and draws the system's Helvetica.
        env.PANGOCAIRO_BACKEND = 'fc';
      }
      const entry = this.entryPath(options.entry);
      child = spawn(
        options.node ?? process.execPath,
        [
          ...permissionArgs({
            profile,
            entry,
            folder: this.folder,
            readPaths: options.readPaths,
          }),
          ...(options.execArgv ?? []),
          realPath(entry),
        ],
        {
          cwd: this.folder,
          env,
          // fd 3 is the protocol; stdin is only there so its end can mean "the host is gone". fd 3 carries both
          // directions, so on Windows it must be an OVERLAPPED pipe: on a synchronous pipe handle a pending read
          // blocks every write, and the worker's first line never leaves (`overlapped` is `pipe` elsewhere).
          stdio: ['pipe', 'pipe', 'pipe', 'overlapped'],
          windowsHide: true,
          // A group of its own on POSIX, so the kill reaches whatever it started.
          detached: process.platform !== 'win32',
        },
      );
      this.tree = profile.childProcess;
      this.threads = profile.unlimited;
    } catch (error) {
      if (this.ownsFolder) removeWorkDir(this.folder);
      throw error;
    }
    this.child = child;
    this.channel = child.stdio[3] as Socket;
    this.pid = child.pid ?? 0;
    let markReady: () => void = () => {};
    this.ready = new Promise<void>((resolve) => (markReady = resolve));

    const reader = new LineReader((line) => this.onLine(line, markReady));
    this.channel.setEncoding('utf8');
    this.channel.on('data', (chunk: string) => {
      // Once the host has decided to end it, nothing it says counts: on Windows the kill is a program of its own
      // (`taskkill`), and a worker past its limit could answer before that has run.
      if (this.gone || this.protocolFailure || this.killedByHost) return;
      try {
        this.count(chunk.length);
        reader.push(chunk);
      } catch {
        this.protocolFailure = true;
        this.kill();
      }
    });
    this.channel.on('error', () => {});
    // stdout is diagnostics: read so the pipe never fills, kept nowhere.
    child.stdout?.on('data', () => {});
    child.stdout?.on('error', () => {});
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => this.onStderr(chunk));
    child.stderr?.on('error', () => {});
    child.stdin?.on('error', () => {});

    this.exited = new Promise<ExitInfo>((resolve) => {
      let finished = false;
      const done = (code: number | null, signal: NodeJS.Signals | null) => {
        if (finished) return;
        finished = true;
        this.gone = true;
        this.deadline.clear();
        // An escapee that kept a pipe open must not keep this object (and its readers) alive.
        for (const stream of [child.stdin, child.stdout, child.stderr, this.channel])
          stream?.destroy();
        markReady();
        // After `close`, so the stderr that names the watchdog's verdict has been read.
        const reason = this.classify();
        const failure = new ProcError(
          reason === 'exited' ? 'crashed' : reason,
          `worker ended: ${reason}`,
        );
        for (const call of this.calls.values()) call.reject(failure);
        this.calls.clear();
        resolve({ code, signal, reason });
        // After the answer: removing a folder a worker locked or left open must never stop it getting out.
        if (this.ownsFolder && !removeWorkDir(this.folder)) removeWorkDirSoon(this.folder);
      };
      child.on('exit', (code, signal) => {
        this.reaped = true;
        // Whatever it started must not keep its pipes open (and `close` waiting): the group only, and only now,
        // while the group id cannot have been reused. Windows does nothing here: a pid is recycled quickly.
        if (process.platform !== 'win32') killTree(this.pid, process.platform, { groupOnly: true });
        // Output written just before the exit is still in the pipe: read it, until `close` or this fallback.
        setTimeout(() => done(code, signal), 500).unref();
      });
      child.on('close', (code, signal) => done(code, signal));
      child.on('error', () => done(null, null));
    });

    const hardMs = options.budgetMs + (options.graceMs ?? 2000);
    if (options.startTimeoutMs === undefined) {
      this.arm(hardMs);
    } else {
      this.budgetAtReady = hardMs;
      this.arm(options.startTimeoutMs, () => (this.startFailed = true));
    }

    this.write({
      type: 'init',
      budgetMs: options.budgetMs,
      rssCapBytes: options.rssCapBytes,
      nonce: this.nonce,
      tree: this.tree,
      threads: this.threads,
    });
  }

  private tree = false;
  private threads = false;

  private arm(ms: number, expired?: () => void): void {
    this.deadline = awake.after(ms, () => {
      expired?.();
      this.kill();
    });
  }

  private makeFolder(root: string | undefined): string {
    return makeSafeWorkDir(root ?? os.tmpdir());
  }

  /** An entry whose path the flags cannot carry is copied into the folder (the bundle is one self-contained file). */
  private entryPath(entry: string): string {
    if (!/[,*]/.test(path.resolve(entry))) return entry;
    const copy = path.join(this.folder, 'worker.mjs');
    copyFileSync(entry, copy);
    return copy;
  }

  /** One request; resolves with the handler's result, rejects with a `ProcError` if the worker ends first. */
  call<T = unknown>(payload: unknown, onProgress?: (value: unknown) => void): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      if (this.gone) return reject(new ProcError('crashed', 'the worker has ended'));
      if (this.started >= 1 && !this.reuse) {
        return reject(new ProcError('failed', 'a worker serves one request'));
      }
      this.started += 1;
      this.calls.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress,
        seen: 0,
        startBytes: this.received,
      });
      this.write({ type: 'request', id, payload });
    });
  }

  cancel(id = 1): void {
    this.write({ type: 'cancel', id });
  }

  /** The host ends the worker and everything it started; the failure reads `deadline` (the host's decision). */
  kill(): void {
    // Never after the reap: a deadline, a close grace timer, an abort or a late protocol failure can all land in the
    // window between `exit` and `close`, and `taskkill /T` on a recycled pid ends someone else's tree.
    if (!this.pid || this.gone || this.reaped) return;
    this.killedByHost = true;
    this.killer(this.pid);
  }

  /** Ends stdin, the worker's cue to leave, and kills it if it stays. */
  async close(graceMs = 1000): Promise<ExitInfo> {
    this.child.stdin?.end();
    this.channel.end();
    const timer = setTimeout(() => this.kill(), graceMs);
    try {
      return await this.exited;
    } finally {
      clearTimeout(timer);
    }
  }

  private write(message: HostMessage): void {
    if (!this.gone) this.channel.write(encode(message));
  }

  /** Bytes in, per second and per call, before a line is even split. */
  private count(bytes: number): void {
    this.received += bytes;
    const now = Date.now();
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.windowCount = 0;
      this.windowBytes = 0;
    }
    this.windowBytes += bytes;
    if (this.windowBytes > this.maxBytesPerSecond) throw new ProtocolError('too many bytes');
    for (const call of this.calls.values()) {
      if (this.received - call.startBytes > this.maxBytesPerCall) {
        throw new ProtocolError('too many bytes for one call');
      }
    }
  }

  private onLine(line: string, markReady: () => void): void {
    // A progress line is small, and is checked before JSON.parse spends time on it.
    if (line.startsWith(PROGRESS_PREFIX) && line.length > MAX_PROGRESS_LINE) {
      throw new ProtocolError('a progress line that is too long');
    }
    const message: WorkerMessage = decodeWorker(line);
    if (++this.windowCount > this.maxPerSecond) throw new ProtocolError('too many messages');
    if (message.type === 'ready') {
      // once only: a worker repeating `ready` must not push its deadline back
      if (this.budgetAtReady !== null) {
        this.deadline.clear();
        this.arm(this.budgetAtReady);
        this.budgetAtReady = null;
      }
      return markReady();
    }
    const call = this.calls.get(message.id);
    if (!call) throw new ProtocolError('a reply to nothing');
    if (++call.seen > this.maxPerCall) throw new ProtocolError('too many messages for one call');
    if (message.type === 'progress') {
      try {
        call.onProgress?.(message.value);
      } catch {
        // the caller's callback failing is the caller's: it must not end the worker as a protocol failure
      }
      return;
    }
    this.calls.delete(message.id);
    if (message.type === 'result') call.resolve(message.value);
    else call.reject(new ProcError('failed', message.message, message.code));
  }

  /**
   * Looks for the watchdog's line as stderr arrives, so a flood of other text before it cannot push it out of a
   * tail. Only a line with this spawn's nonce counts, and the nonce is never in a file, so file-derived text
   * (a library's error message echoing a file name) cannot forge a verdict.
   */
  private onStderr(chunk: string): void {
    this.stderrWindow = (this.stderrWindow + chunk).slice(-512);
    const named = new RegExp(`${WATCHDOG_PREFIX}${this.nonce} (budget|memory|parent)`).exec(
      this.stderrWindow,
    );
    if (named) this.verdict = named[1] as ProcFailure;
  }

  private classify(): ProcFailure | 'exited' {
    if (this.protocolFailure) return 'protocol';
    if (this.verdict) return this.verdict;
    if (this.killedByHost) return this.startFailed ? 'startup' : 'deadline';
    return this.calls.size > 0 ? 'crashed' : 'exited';
  }
}

export function spawnWorker(options: WorkerOptions): WorkerProcess {
  return new WorkerProcess(options);
}

/** A one-shot run: spawn, one request, the result, then the worker is closed. */
export async function runOnce<T = unknown>(
  options: WorkerOptions,
  payload: unknown,
  onProgress?: (value: unknown) => void,
): Promise<T> {
  const worker = spawnWorker(options);
  try {
    return await worker.call<T>(payload, onProgress);
  } finally {
    await worker.close();
  }
}
