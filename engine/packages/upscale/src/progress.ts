// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What a running image reports to its job, and the cooperative cancel check that goes with it.
//
// `begin(step)` names the step on the job (`stage`) and checks for a cancel; the upscale calls `tile(done, total)`
// for each model tile, which checks for a cancel every time and writes the job at most once a second. `value` is the
// share of the image done, steps weighted by their time (the upscale is 90% of a pipeline that has one), so it only
// grows within an image. The database is behind two ports the task fills: a write that finds the
// database busy returns false and is skipped (the next one catches up), a busy cancel check answers "not cancelled".

import { awake } from '@imageprep/procs';

export const WRITE_EVERY_MS = 1000;
export const UPSCALE_WEIGHT = 0.9;
export const LABELS: Readonly<Record<string, string>> = {
  upscale: 'Upscaling',
  resize: 'Resizing',
  format: 'Encoding',
};

/** The job was cancelled: the image stops and keeps nothing (`TaskCancelled`). */
export class TaskCancelled extends Error {
  constructor() {
    super('Cancelled by the user.');
    this.name = 'TaskCancelled';
  }
}

/** A step's label on the job: `LABELS`, else the name with `_` as spaces, first letter upper case. */
export function label(stepName: string): string {
  const known = LABELS[stepName];
  if (known) return known;
  const text = stepName.replaceAll('_', ' ');
  // capitalised: the first character upper, the rest lower
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
}

/** Each step's share of the image: the upscale takes `UPSCALE_WEIGHT`, the rest split what is left. */
export function weights(names: readonly string[]): number[] {
  if (!names.length) return [];
  if (!names.includes('upscale') || names.length === 1) return names.map(() => 1 / names.length);
  const rest = (1 - UPSCALE_WEIGHT) / (names.length - 1);
  return names.map((n) => (n === 'upscale' ? UPSCALE_WEIGHT : rest));
}

export interface ProgressPorts {
  /**
   * `UPDATE` the job's `stage`, `image_progress` and `image_eta_seconds` unless it is cancelled, within its
   * organization. False when the database was busy (the write is skipped).
   */
  write(stage: string, value: number, etaSeconds: number | null): Promise<boolean>;
  /** Whether the job (within its organization) is cancelled; a busy database answers false. */
  isCancelled(): Promise<boolean>;
  /** Monotonic milliseconds. */
  now?: () => number;
}

/** Round the non-negative ETA seconds, halves to even. */
function roundHalfEven(x: number): number {
  const r = Math.round(x);
  return r - x === 0.5 && r % 2 === 1 ? r - 1 : r;
}

export class ImageProgress {
  readonly weights: number[];
  private index = -1;
  private base = 0;
  private stepStarted = 0;
  private lastWrite = Number.NEGATIVE_INFINITY;
  private written = 0;
  private readonly now: () => number;

  constructor(
    readonly names: readonly string[],
    private readonly ports: ProgressPorts,
  ) {
    this.weights = weights(names);
    this.now = ports.now ?? awake.now;
  }

  async checkCancelled(): Promise<void> {
    if (await this.ports.isCancelled()) throw new TaskCancelled();
  }

  /** A step starts: check for a cancel, and name it on the job. */
  async begin(stepName: string): Promise<void> {
    await this.checkCancelled();
    if (this.index >= 0) this.base += this.weights[this.index] ?? 0;
    this.index += 1;
    this.stepStarted = this.now();
    await this.write(label(stepName), 0, null, true);
  }

  /** The upscale has done `done` of `total` tiles. */
  async tile(done: number, total: number): Promise<void> {
    await this.checkCancelled();
    const fraction = total ? done / total : 1;
    const eta = done
      ? roundHalfEven(((this.now() - this.stepStarted) / 1000 / done) * (total - done))
      : null;
    const text =
      done < total ? `${label('upscale')} (tile ${done + 1} of ${total})` : label('upscale');
    await this.write(text, fraction, eta, done >= total);
  }

  private async write(
    text: string,
    stepFraction: number,
    eta: number | null,
    force: boolean,
  ): Promise<void> {
    const now = this.now();
    if (!force && now - this.lastWrite < WRITE_EVERY_MS) return;
    const weight =
      this.index >= 0 && this.index < this.weights.length ? this.weights[this.index]! : 0;
    const value = Math.max(this.written, Math.min(1, this.base + weight * stepFraction));
    if (!(await this.ports.write(text, value, eta))) return;
    this.lastWrite = now;
    this.written = value;
  }
}
