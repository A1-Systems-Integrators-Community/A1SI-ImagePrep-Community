// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A test that does not run is one nobody hears of. This Vitest global setup says, at the end of a run, how many did not run
// on this computer and why, and fails the run when they are not exactly the ones that are listed: one more, or one that ran
// after all.
//
// The list is `not-run.json` in the folder of the tests it names: `[{ "file", "test" (its full name), "on", "why" }]`.
// `on` says where: `win32`, `darwin`, `linux`, `posix`, `root` (the user may do everything) or `small` (no large tests).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describeMachine, machine } from './machine.mjs';

export const LIST = 'not-run.json';

const PLACES = {
  win32: (m) => m.platform === 'win32',
  darwin: (m) => m.platform === 'darwin',
  linux: (m) => m.platform === 'linux',
  posix: (m) => m.platform !== 'win32',
  root: (m) => m.root,
  small: (m) => !m.large,
};

/** The entries of a folder's list; throws for one that says nothing or a place nobody knows. */
export function readList(folder) {
  const file = path.join(folder, LIST);
  if (!existsSync(file)) return [];
  const entries = JSON.parse(readFileSync(file, 'utf8'));
  for (const { file: test, test: name, on, why } of entries) {
    if (!test || !name || !why || ![on].flat().every((place) => Object.hasOwn(PLACES, place)))
      throw new Error(`${file}: "${name}" needs a file, a test, a place (on) and a reason (why)`);
    if (!existsSync(path.join(folder, test)))
      throw new Error(`${file} names ${test}: no such file`);
  }
  return entries;
}

/**
 * Compares what did not run with the lists. `files`: each test file that ran, `{ file (absolute), failed, tests: [{ name,
 * skipped }] }`. A file that failed as a whole ran none of its tests, and says so itself.
 */
export function compareNotRun(files, m = machine, read = readList) {
  const notRun = [];
  const problems = [];
  for (const { file, failed, tests } of files) {
    const folder = path.dirname(file);
    const listed = new Map(
      read(folder)
        .filter((entry) => entry.file === path.basename(file))
        .map((entry) => [entry.test, entry]),
    );
    const here = (entry) => [entry.on].flat().some((place) => PLACES[place](m));
    const names = new Set(tests.map((test) => test.name));
    for (const [name, entry] of listed) {
      if (!failed && !names.has(name))
        problems.push(`${file}: no test "${name}", which ${LIST} names`);
      else if (here(entry) && tests.some((test) => test.name === name && !test.skipped))
        problems.push(`${file}: "${name}" ran, and ${LIST} says it does not here (${entry.why})`);
    }
    for (const { name, skipped } of tests) {
      if (!skipped) continue;
      const entry = listed.get(name);
      if (entry && here(entry)) notRun.push({ file, name, why: entry.why });
      else if (!failed)
        problems.push(`${file}: "${name}" did not run, and ${LIST} gives no reason`);
    }
  }
  return { notRun, problems };
}

/** What Vitest knows of the run, for `compareNotRun`. */
function ranFiles(vitest) {
  return vitest.state.getTestModules().map((ran) => {
    const tests = [...ran.children.allTests()];
    // A `beforeAll` or an import that failed: the file's tests are marked as skipped
    const suites = [ran, ...ran.children.allSuites()];
    return {
      file: path.resolve(ran.task.filepath),
      failed: suites.some((suite) => suite.errors().length > 0),
      tests: tests.map((test) => ({
        name: test.fullName,
        skipped: test.result().state === 'skipped',
      })),
    };
  });
}

export default function setup(project) {
  const { vitest } = project;
  // A run by name (`-t`) skips the rest on purpose, and so does a run that is watched or was stopped
  const checked = () =>
    !vitest.config.testNamePattern && !vitest.config.watch && !vitest.isCancelling;
  if (checked()) vitest.logger.log(` ${describeMachine()}`);
  return () => {
    if (!checked()) return;
    const { notRun, problems } = compareNotRun(ranFiles(vitest));
    const short = (text) => text.replace(`${path.resolve(vitest.config.root)}${path.sep}`, '');
    vitest.logger.log(`\n Not run on this computer: ${notRun.length}`);
    for (const { file, name, why } of notRun)
      vitest.logger.log(`   ${short(file)} > ${name}: ${why}`);
    if (problems.length === 0) return;
    vitest.logger.error(`\n The tests that did not run are not the ones listed (${LIST}):`);
    for (const problem of problems) vitest.logger.error(`   ${short(problem)}`);
    process.exitCode = 1;
  };
}
