// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Starts the engine, hands it this run's tokens, and keeps one running: a new one takes the place of one that ended or
 * stopped answering. It is `ready` only once it has answered, and whoever needs it can wait for that (`ready`), so nothing
 * has to be refused because the engine is on its way.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { isFinal } from '../crash';
import { sidecarEnv, sidecarFolder, type SidecarCommand } from './command';
import { handshakeLine, newToken, parseReady, parseStep } from './protocol';
import { engineAnswers } from './request';
import type { StartStep } from './state';

export interface SidecarSession {
  /** The engine's private socket, or its pipe on Windows. */
  socketPath: string;
  launchToken: string;
  /** For the main process alone (routes that take a filesystem path). */
  mainToken: string;
}

export type SidecarState =
  /** `again`: it takes the place of one that was ready. */
  | { status: 'starting'; step: StartStep; again: boolean }
  /** `busy`: it has not answered for a while. */
  | { status: 'ready'; busy: boolean }
  | { status: 'failed'; reason: string; exitCode: number | null }
  | { status: 'stopped' };

export interface SupervisorOptions {
  command: SidecarCommand;
  allowedOrigin: string;
  /** The folder that all profiles of this install share. */
  installDir: string;
  /** The profile's secrets, sent in the handshake line. */
  secrets?: Record<string, string>;
  onState?: (state: SidecarState) => void;
  /** The engine's own output, tokens removed. */
  log?: (line: string) => void;
  /** How long a start may say nothing, but for the steps whose length is the library's (`UNTIMED_STEPS`). */
  silenceMs?: number;
  /** How long the first answer may take. */
  answerMs?: number;
  /** How often a running engine is asked whether it answers, and how long it has to. */
  watchMs?: number;
  /** This many questions in a row with no answer: it is `busy`, and then given up on. */
  busyAfter?: number;
  goneAfter?: number;
  /** This many restarts in a row, then give up. */
  maxRestarts?: number;
  /** An engine that stayed ready this long starts the count again. */
  stableAfterMs?: number;
  restartDelayMs?: number;
  stopTimeoutMs?: number;
}

/**
 * Reading every page of a large library, copying it or upgrading it takes as long as the disk needs, and an engine ended
 * in the middle of it would only begin again: these are never cut short. The page says what is going on, and the person
 * can quit.
 */
const UNTIMED_STEPS: ReadonlySet<StartStep> = new Set(['checking', 'backing_up', 'upgrading']);

/** Longer than the engine gives a running job to be put back on the queue (5 s), so that it is not cut off at it. */
const STOP_MS = 12_000;

const MAX_LINE = 64 * 1024;

/** Calls `onLine` for each full line; a line over the limit is dropped whole, so no part of it is logged. */
function lines(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
  let buffer = '';
  let dropping = false;
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    const parts = (buffer + chunk).split('\n');
    buffer = parts.pop() ?? '';
    for (const part of parts) {
      if (!dropping) onLine(part);
      dropping = false;
    }
    if (buffer.length > MAX_LINE) {
      buffer = '';
      dropping = true;
    }
  });
}

export class Supervisor {
  private child: ChildProcessWithoutNullStreams | null = null;
  private current: SidecarSession | null = null;
  /** Restarts since the last engine that stayed ready. */
  private restarts = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  /** One was ready since the last `start`: the next takes its place, and who was signed in stays so. */
  private wasReady = false;
  private waiting: ((session: SidecarSession | null) => void)[] = [];
  /** `stop` was called since the last `start`: a `replace` on its way starts nothing. */
  private halted = false;
  // One pair for the run of a library: the page's signed links outlive an engine, not the library.
  private launchToken = newToken();
  private mainToken = newToken();

  constructor(private readonly options: SupervisorOptions) {}

  /** The running engine, or null while there is none that answers. */
  get session(): SidecarSession | null {
    return this.current;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  /** Whether an engine is on its way in the place of one that ended: there may be work, and nobody to say so. */
  get replacing(): boolean {
    return this.current === null && this.wasReady && (this.child ?? this.restartTimer) !== null;
  }

  /** The running engine as soon as there is one, however long that takes; null once the shell has stopped it for good. */
  ready(): Promise<SidecarSession | null> {
    if (this.current || this.stopping) return Promise.resolve(this.current);
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  /** `fresh`: the library was replaced under the last one (a restore), so nobody stays signed in. */
  start(options: { fresh?: boolean } = {}): void {
    if (this.child || this.restartTimer) return;
    this.stopping = false;
    this.halted = false;
    this.restarts = 0;
    if (options.fresh) {
      this.wasReady = false;
      this.launchToken = newToken();
      this.mainToken = newToken();
    }
    this.launch();
  }

  /** Ends stdin (the engine's signal to leave), then kills it if it stays. What waits for one is let go. */
  async stop(): Promise<void> {
    this.halted = true;
    this.stopping = true;
    await this.end();
    this.release(null);
    this.emit({ status: 'stopped' });
  }

  /** Another engine after the library was replaced: what waits goes on waiting. */
  async replace(): Promise<void> {
    this.halted = false;
    this.stopping = true;
    await this.end();
    if (!this.halted) this.start({ fresh: true });
  }

  private async end(): Promise<void> {
    this.current = null;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const kill = setTimeout(() => child.kill('SIGKILL'), this.options.stopTimeoutMs ?? STOP_MS);
      const done = () => {
        clearTimeout(kill);
        resolve();
      };
      child.once('exit', done);
      child.once('error', done);
      child.stdin.end();
    });
  }

  private emit(state: SidecarState): void {
    this.options.onState?.(state);
  }

  private release(session: SidecarSession | null): void {
    for (const resolve of this.waiting.splice(0)) resolve(session);
  }

  private launch(): void {
    const {
      command,
      allowedOrigin,
      installDir,
      silenceMs = 60_000,
      answerMs = 30_000,
    } = this.options;
    const { launchToken, mainToken } = this;
    const again = this.wasReady;
    const hidden = [launchToken, mainToken, ...Object.values(this.options.secrets ?? {})];
    const redact = (line: string) =>
      hidden.reduce((out, value) => out.replaceAll(value, '[redacted]'), line);
    const log = (line: string) => this.options.log?.(redact(line));

    this.emit({ status: 'starting', step: 'opening', again });
    const child = spawn(command.executable, [...command.args], {
      cwd: sidecarFolder(command),
      env: sidecarEnv(process.env),
      stdio: 'pipe',
      windowsHide: true,
    });
    this.child = child;

    let said = false;
    let readyAt = 0;
    let ended = false;
    let failure = '';
    const abort = (reason: string) => {
      if (ended || failure) return;
      failure = reason;
      this.current = null;
      child.kill('SIGKILL');
    };
    let silence: NodeJS.Timeout | undefined;
    const expect = (ms: number | null, reason: string) => {
      clearTimeout(silence);
      if (ms !== null) silence = setTimeout(() => abort(reason), ms);
    };
    expect(silenceMs, `nothing heard for ${silenceMs} ms`);

    const end = (reason: string, exitCode: number | null = null) => {
      if (ended) return;
      ended = true;
      clearTimeout(silence);
      this.current = null;
      this.child = null;
      if (this.stopping) return;
      // An attempt that never became ready counts however long it took.
      const { stableAfterMs = 60_000 } = this.options;
      if (readyAt > 0 && Date.now() - readyAt >= stableAfterMs) this.restarts = 0;
      this.restart(failure || reason, failure ? null : exitCode);
    };
    child.on('error', (error) => end(`sidecar did not start: ${error.message}`));
    child.on('exit', (code, signal) => end(`sidecar ended (${signal ?? code})`, code));
    const over = () => ended || failure !== '' || this.stopping;

    const answered = async (session: SidecarSession) => {
      expect(null, '');
      // `READY` says it listens. That this process gets an answer is what counts.
      const answer = await engineAnswers(session, answerMs);
      if (over()) return;
      if (answer !== 'yes') return abort('it does not answer');
      readyAt = Date.now();
      this.current = session;
      this.wasReady = true;
      this.emit({ status: 'ready', busy: false });
      this.release(session);
      void this.watch(session, over, abort);
    };

    lines(child.stderr, log);
    lines(child.stdout, (line) => {
      if (said || over()) return log(line);
      const step = parseStep(line);
      if (step) {
        const patient = UNTIMED_STEPS.has(step);
        expect(patient ? null : silenceMs, `nothing heard for ${silenceMs} ms (${step})`);
        this.emit({ status: 'starting', step, again });
        return;
      }
      let socketPath: string | null;
      try {
        socketPath = parseReady(line);
      } catch (error) {
        return abort((error as Error).message);
      }
      if (socketPath === null) return log(line);
      said = true;
      void answered({ socketPath, launchToken, mainToken });
    });

    // An engine that ends before reading leaves a broken pipe; its exit is what gets handled.
    child.stdin.on('error', () => {});
    child.stdin.write(
      handshakeLine({
        launch_token: launchToken,
        main_token: mainToken,
        allowed_origin: allowedOrigin,
        install_dir: installDir,
        ...(this.options.secrets && { secrets: this.options.secrets }),
        ...(again && { resumed: true }),
      }),
    );
  }

  /**
   * Asks a running engine now and then whether it still answers. Counted in questions, not in time on the clock, so a
   * computer that slept has asked nothing and holds nothing against it.
   */
  private async watch(
    session: SidecarSession,
    over: () => boolean,
    abort: (reason: string) => void,
  ): Promise<void> {
    const { watchMs = 10_000, busyAfter = 2, goneAfter = 12 } = this.options;
    let missed = 0;
    while (!over()) {
      await new Promise((resolve) => setTimeout(resolve, watchMs).unref());
      if (over()) return;
      const answer = await engineAnswers(session, watchMs);
      if (over()) return;
      if (answer === 'gone') return abort('its address is gone');
      const well = answer === 'yes';
      const before = missed;
      missed = well ? 0 : missed + 1;
      if (missed === busyAfter) this.emit({ status: 'ready', busy: true });
      if (well && before >= busyAfter) this.emit({ status: 'ready', busy: false });
      if (missed >= goneAfter) return abort('it stopped answering');
    }
  }

  private restart(reason: string, exitCode: number | null): void {
    const { maxRestarts = 3, restartDelayMs = 500 } = this.options;
    this.options.log?.(reason);
    if (isFinal(exitCode) || this.restarts >= maxRestarts) {
      this.emit({ status: 'failed', reason, exitCode });
      return;
    }
    this.restarts += 1;
    this.emit({ status: 'starting', step: 'opening', again: this.wasReady });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.launch();
    }, restartDelayMs);
  }
}
