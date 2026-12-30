// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Opening from '@/components/Session/Opening';
import { useEngineStore } from '@/store/engine';
import { useSessionStore } from '@/store/session';
import type { EngineState } from '@/utils/desktopShell';
import EngineNotice from '../EngineNotice';

let tell: (state: EngineState) => void;
const stop = vi.fn();
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const say = (state: EngineState) => act(() => tell(state));

beforeEach(() => {
  vi.useFakeTimers();
  window.imageprepShell = {
    importImages: vi.fn(),
    onEngineState: (listener: (state: EngineState) => void) => {
      tell = listener;
      return stop;
    },
  } as never;
  useSessionStore.setState({ phase: 'open' });
});

afterEach(() => {
  vi.useRealTimers();
  delete window.imageprepShell;
  useEngineStore.setState({ state: { status: 'ready' } });
  useSessionStore.setState({ phase: 'loading' });
});

describe('EngineNotice', () => {
  it('says nothing of an engine that is replaced in a moment', async () => {
    render(<EngineNotice />);
    say({ status: 'restarting' });
    await pass(1000);
    say({ status: 'ready' });
    await pass(5000);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it.each([
    ['restarting', /picking up where it left off/],
    ['busy', /ImagePrep is busy/],
  ] as const)('says what goes on while it is %s, until it is over', async (status, words) => {
    render(<EngineNotice />);
    say({ status });
    await pass(1600);
    expect(screen.getByRole('status')).toHaveTextContent(words);
    say({ status: 'ready' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('leaves a library that is still opening to the opening screen, and stops listening', async () => {
    useSessionStore.setState({ phase: 'loading' });
    const { unmount } = render(<EngineNotice />);
    say({ status: 'restarting' });
    await pass(3000);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    unmount();
    expect(stop).toHaveBeenCalled();
  });
});

describe('Opening', () => {
  const opening = (state: EngineState) => useEngineStore.setState({ state });

  it('has no words for a start that is over in a moment', async () => {
    opening({ status: 'opening', step: 'opening' });
    render(<Opening />);
    await pass(400);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByRole('progressbar', { name: 'Loading' })).toBeInTheDocument();
    await pass(200);
    expect(screen.getByRole('status')).toHaveTextContent('Opening your library…');
  });

  it.each([
    ['waiting', /finish closing/],
    ['checking', /Checking your library/],
    ['backing_up', /Backing up/],
    ['upgrading', /Updating your library/],
  ] as const)('says what a long start is doing (%s)', async (step, words) => {
    opening({ status: 'opening', step });
    render(<Opening />);
    await pass(600);
    expect(screen.getByRole('status')).toHaveTextContent(words);
    expect(screen.queryByText(/slow disk/)).not.toBeInTheDocument();
    await pass(15_000);
    expect(screen.getByText(/slow disk/)).toBeInTheDocument();
  });

  it('waits for nothing once the engine gave up: main’s dialog has the reason', async () => {
    opening({ status: 'stopped' });
    render(<Opening />);
    await pass(600);
    expect(screen.getByRole('status')).toHaveTextContent('Your library is not open.');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });
});
