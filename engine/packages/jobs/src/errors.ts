// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What a task body throws, and why its signal was aborted.

/** A body asks to run again `countdownSeconds` later. */
export class Retry extends Error {
  constructor(readonly countdownSeconds = 0) {
    super('retry');
    this.name = 'Retry';
  }
}

/** The task's soft time limit passed: its signal is aborted with this. Never swallow it. */
export class SoftTimeLimitExceeded extends Error {
  constructor() {
    super('the soft time limit passed');
    this.name = 'SoftTimeLimitExceeded';
  }
}

/** The user cancelled the job this task works for: its signal is aborted with this. */
export class TaskCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'TaskCancelled';
  }
}

/** The app is stopping: the task goes back on the queue (not a crash). */
export class AppStopping extends Error {
  constructor() {
    super('the app is stopping');
    this.name = 'AppStopping';
  }
}
