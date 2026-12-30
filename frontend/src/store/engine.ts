// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Where the engine stands, as the shell says it (`desktop/src/sidecar/state.ts`). The page never works this out from a
 * request that failed: the shell keeps requests waiting while there is no engine, and this is what is shown meanwhile.
 */
import { create } from 'zustand';
import { getShell, type EngineState } from '@/utils/desktopShell';

interface EngineStore {
  state: EngineState;
}

export const useEngineStore = create<EngineStore>(() => ({
  // Without a shell (a test's browser) there is no one to say otherwise.
  state: { status: 'ready' },
}));

/** Listens to the shell; returns what stops it. */
export function followEngine(): (() => void) | undefined {
  return getShell()?.onEngineState?.((state) => useEngineStore.setState({ state }));
}
