// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What a test run takes from the computer it runs on: the one place that decides it, for the engine's, the shell's and
// the page's tests. Read from the system, the cores and the memory; a variable overrides each.
//
//   IMAGEPREP_TEST_WORKERS      test files at once (1 to 64)
//   IMAGEPREP_TEST_SLOWER       how many times longer a time limit written into a test is (1 to 20)
//   IMAGEPREP_TEST_LARGE        yes or no: the tests that need over a gigabyte of memory
//   IMAGEPREP_TEST_ACCELERATOR  coreml, dml or none: what the upscale has to find
//
// **Nothing here changes what counts as a pass**: no result, tolerance or count of a test may depend on it (machine.test.ts
// holds that). A limit that is the app's own is never made longer by `limit`: one that is too short here is a finding. The
// app reads none of these variables.
//
// Measured: a Mac (arm64, 12 cores) is the measure of all, 1. Windows 11 (8 threads, 2026-12-29): the same tests took 2 to
// 4 times as long, starting a process most of all. The other figures are starting values.
import os from 'node:os';

const GIB = 1024 ** 3;

/** One override; `read` throws for a value that is not one, so that a typing mistake is no silent default. */
function override(env, name, read, otherwise) {
  const text = env[`IMAGEPREP_TEST_${name}`];
  if (text === undefined || text === '') return otherwise;
  const value = read(text);
  if (value === undefined) throw new Error(`IMAGEPREP_TEST_${name} cannot be "${text}"`);
  return value;
}
const between = (from, to, whole) => (text) => {
  const value = Number(text);
  return value >= from && value <= to && (!whole || Number.isInteger(value)) ? value : undefined;
};
const oneOf = (values) => (text) => (Object.hasOwn(values, text) ? values[text] : undefined);

/** The parameters of a computer. Pure: the tests ask it about others. */
export function machineFor({ platform, arch, cores, memory, root = false }, env = {}) {
  const arm = platform === 'linux' && arch === 'arm64';
  const small = memory < 6 * GIB;
  let slower = 1;
  if (platform === 'win32' || arm || cores <= 4) slower = 2;
  if (arm && cores <= 4) slower = 6;
  let workers = 2;
  if (platform === 'linux' && !arm && cores >= 8 && memory >= 16 * GIB) workers = 4;
  if (small) workers = 1;
  const accelerator = { darwin: 'coreml', win32: 'dml' }[platform] ?? null;
  return {
    platform,
    root,
    workers: override(env, 'WORKERS', between(1, 64, true), workers),
    slower: override(env, 'SLOWER', between(1, 20, false), slower),
    large: override(env, 'LARGE', oneOf({ yes: true, no: false }), !small),
    accelerator: override(
      env,
      'ACCELERATOR',
      oneOf({ coreml: 'coreml', dml: 'dml', none: null }),
      accelerator,
    ),
  };
}

/** This computer's. */
export const machine = Object.freeze(
  machineFor(
    {
      platform: process.platform,
      arch: process.arch,
      cores: os.availableParallelism(),
      memory: os.totalmem(),
      root: process.getuid?.() === 0,
    },
    process.env,
  ),
);

/** A time limit written into a test, in milliseconds, for this computer. Only for a limit that guards against a hang: never
 *  for one the test expects to be reached, nor for one of the app's own. */
export const limit = (ms) => Math.round(ms * machine.slower);

/** The parameters in one line, for the top of a run. */
export const describeMachine = (m = machine) =>
  `${m.platform}: ${m.workers} test files at once, time limits x${m.slower}, ` +
  `${m.large ? 'the large tests too' : 'without the large tests'}, accelerator ${m.accelerator ?? 'none'}`;
