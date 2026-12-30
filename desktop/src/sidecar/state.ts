// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What the page is told about the engine, so that it never has to guess from a request that failed. No address, token,
 * path or reason: a word from a closed set, and while it opens, what it is doing. `preload.ts` repeats the channel and
 * the words.
 */
import type { SidecarState } from './supervisor';

export const ENGINE_CHANNEL = 'imageprep:engine';

/** What a start may be doing (the engine's `StartStep`). */
export const START_STEPS = ['opening', 'waiting', 'checking', 'backing_up', 'upgrading'] as const;
export type StartStep = (typeof START_STEPS)[number];

export type EngineView =
  /** The first start of this run, or one the person asked for. */
  | { status: 'opening'; step: StartStep }
  | { status: 'ready' }
  /** It ended by itself and another takes its place: requests wait. */
  | { status: 'restarting' }
  /** It runs and has not answered for a while. */
  | { status: 'busy' }
  /** It could not be started: main's dialog says why and what can be done. */
  | { status: 'stopped' };

export function engineView(state: SidecarState): EngineView {
  switch (state.status) {
    case 'starting':
      return state.again ? { status: 'restarting' } : { status: 'opening', step: state.step };
    case 'ready':
      return { status: state.busy ? 'busy' : 'ready' };
    default:
      return { status: 'stopped' };
  }
}
