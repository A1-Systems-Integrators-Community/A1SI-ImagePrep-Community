// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useState } from 'react';
import { shellContext, type ShellContext, type ShellResult } from '@/utils/desktopShell';
import type { TransferState } from './TransferResultDialog';

/**
 * Runs one bridge call and keeps its state for `TransferResultDialog`. The native dialog opens in the shell's main
 * process; the page waits. A cancelled dialog closes without a result.
 */
export function useTransfer() {
  const [state, setState] = useState<TransferState>({ phase: 'idle' });

  const run = useCallback(
    async (
      title: string,
      call: (context: ShellContext) => Promise<ShellResult>,
    ): Promise<ShellResult | null> => {
      const context = shellContext();
      if (!context) {
        setState({ phase: 'result', title, result: { kind: 'error', code: 'refused' } });
        return null;
      }
      setState({ phase: 'working', title });
      let result: ShellResult;
      try {
        result = await call(context);
      } catch {
        result = { kind: 'error', code: 'refused' };
      }
      setState(
        result.kind === 'cancelled' ? { phase: 'idle' } : { phase: 'result', title, result },
      );
      return result;
    },
    [],
  );

  const close = useCallback(() => setState({ phase: 'idle' }), []);
  return { state, run, close };
}
