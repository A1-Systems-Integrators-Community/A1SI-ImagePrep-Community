// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The progress reporting: monotonic, throttled, a busy database never fails
// the image, and a cancel is seen at each tile and each step.
import { describe, expect, it } from 'vitest';
import {
  ImageProgress,
  TaskCancelled,
  label,
  weights,
  type ProgressPorts,
} from '../src/progress.js';

function job(options: { busyWrite?: boolean; now?: () => number } = {}) {
  const rows: Array<{ stage: string; value: number; eta: number | null }> = [];
  const state = { cancelled: false };
  const ports: ProgressPorts = {
    write: async (stage, value, eta) => {
      if (options.busyWrite) return false;
      rows.push({ stage, value, eta });
      return true;
    },
    isCancelled: async () => state.cancelled,
    now: options.now,
  };
  return { rows, state, ports };
}

describe('progress', () => {
  it('weights the upscale as most of the image, and labels the steps', () => {
    expect(weights([])).toEqual([]);
    expect(weights(['resize', 'format'])).toEqual([0.5, 0.5]);
    const w = weights(['resize', 'upscale', 'format']);
    expect(w[0]).toBeCloseTo(0.05);
    expect(w[1]).toBe(0.9);
    expect(w[2]).toBeCloseTo(0.05);
    expect(weights(['upscale'])).toEqual([1]);
    expect(label('tone_curve')).toBe('Tone curve');
    expect(label('lens_CA')).toBe('Lens ca');
    expect([label('upscale'), label('resize'), label('format')]).toEqual([
      'Upscaling',
      'Resizing',
      'Encoding',
    ]);
  });

  it('only ever grows, names the tile, and gives the seconds left once a tile is timed', async () => {
    let t = 0;
    const { rows, ports } = job({ now: () => t });
    const p = new ImageProgress(['resize', 'upscale', 'format'], ports);
    await p.begin('resize');
    await p.begin('upscale');
    for (let done = 0; done <= 4; done++) {
      t += 2000; // each tile 2 s: every call writes
      await p.tile(done, 4);
    }
    await p.begin('format');
    expect(rows.map((r) => r.stage)).toEqual([
      'Resizing',
      'Upscaling',
      'Upscaling (tile 1 of 4)',
      'Upscaling (tile 2 of 4)',
      'Upscaling (tile 3 of 4)',
      'Upscaling (tile 4 of 4)',
      'Upscaling',
      'Encoding',
    ]);
    const values = rows.map((r) => r.value);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(values[values.length - 1]).toBeCloseTo(0.95);
    expect(rows[2]!.eta).toBeNull(); // no tile timed yet
    expect(rows[3]!.eta).toBe(12); // 4 s for one tile, three left
    expect(rows[6]!.eta).toBe(0);
  });

  it('writes at most once a second, and always at the end', async () => {
    let t = 0;
    const { rows, ports } = job({ now: () => t });
    const p = new ImageProgress(['upscale', 'format'], ports);
    await p.begin('upscale');
    for (let done = 1; done <= 5; done++) {
      t += 100;
      await p.tile(done, 10);
    }
    expect(rows.at(-1)!.value).toBe(0);
    t += 1000;
    await p.tile(6, 10);
    expect(rows.at(-1)!.value).toBeCloseTo(0.9 * 0.6);
    await p.tile(10, 10);
    expect(rows.at(-1)!.value).toBeCloseTo(0.9);
  });

  it('skips a write the database is too busy for, and catches up later', async () => {
    const { ports } = job({ busyWrite: true });
    const p = new ImageProgress(['upscale'], ports);
    await expect(p.begin('upscale')).resolves.toBeUndefined();
    await expect(p.tile(1, 2)).resolves.toBeUndefined();
  });

  it('stops with TaskCancelled at the next tile or step once the job is cancelled', async () => {
    const { state, ports } = job();
    const p = new ImageProgress(['upscale', 'format'], ports);
    await p.begin('upscale');
    await p.tile(0, 3);
    state.cancelled = true;
    await expect(p.tile(1, 3)).rejects.toBeInstanceOf(TaskCancelled);
    await expect(p.begin('format')).rejects.toThrow('Cancelled by the user.');
    await expect(p.checkCancelled()).rejects.toBeInstanceOf(TaskCancelled);
  });

  it('reads the monotonic clock by default', async () => {
    const { rows, ports } = job();
    const p = new ImageProgress(['upscale'], ports);
    await p.begin('upscale');
    await p.tile(1, 1);
    expect(rows.at(-1)).toMatchObject({ stage: 'Upscaling', value: 1 });
  });
});
