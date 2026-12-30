// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  pageModule,
  setPageModule,
  useModuleScene,
  useOptionsCheck,
  usePresetRows,
  type PageModule,
} from '@/modules';
import { DEFAULT_OPTIONS, useProcessingStore } from '@/store/processing';
import type { ProcessingPresetSummary } from '@/types';

afterEach(() => {
  setPageModule({});
  useProcessingStore.getState().resetOptions();
});

describe('the page’s module', () => {
  it('is empty by itself, and then every hook answers with nothing', () => {
    expect(pageModule).toEqual({});
    expect(renderHook(() => useModuleScene('/anything')).result.current).toEqual([]);
    expect(renderHook(() => useOptionsCheck(DEFAULT_OPTIONS)).result.current).toBeNull();
    const { current: rowOf } = renderHook(() => usePresetRows()).result;
    expect(rowOf({ id: 'a' } as ProcessingPresetSummary)).toEqual({});
  });

  it('answers through the same hooks once it is set', () => {
    const parts: PageModule = {
      useScene: (pathname) => [`at ${pathname}`],
      useOptionsCheck: ({ quality }) => ({ label: `quality ${quality}` }),
      usePresetRows: () => (preset) => ({ secondary: `${preset.id} by hand` }),
    };
    setPageModule(parts);
    expect(pageModule).toBe(parts);
    expect(renderHook(() => useModuleScene('/sketches')).result.current).toEqual(['at /sketches']);
    expect(renderHook(() => useOptionsCheck(DEFAULT_OPTIONS)).result.current).toEqual({
      label: 'quality 90',
    });
    const { current: rowOf } = renderHook(() => usePresetRows()).result;
    expect(rowOf({ id: 'a' } as ProcessingPresetSummary)).toEqual({ secondary: 'a by hand' });
  });

  it('is compiled in where a folder beside it has one', async () => {
    await import('@/modules/compiled');
    // Vitest runs from `frontend/`
    const src = join(process.cwd(), 'src');
    const onDisk = readdirSync(src).some((name) => existsSync(join(src, name, 'module.tsx')));
    expect(Object.keys(pageModule).length > 0).toBe(onDisk);
  });
});
