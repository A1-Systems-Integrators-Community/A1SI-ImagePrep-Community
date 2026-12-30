// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The preload's hold on a drop's paths: whose drops count, for how long, and that the page never gets them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { preloadArguments, type AddedCall, type ShellModule } from '../../src/modules';

type Listener = (event: unknown) => void;

const electron = vi.hoisted(() => ({
  api: {} as Record<string, (options?: unknown) => unknown>,
  invoke: vi.fn().mockResolvedValue({ kind: 'cancelled' }),
}));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: typeof electron.api) => (electron.api = api),
  },
  ipcRenderer: { invoke: electron.invoke, on: vi.fn(), removeListener: vi.fn() },
  // A file of the disk has its path; one a script made has none
  webUtils: { getPathForFile: (file: { path?: string }) => file.path ?? '' },
}));

const listeners = new Map<string, Listener>();
const file = (path?: string) => ({ path });
const fire = (type: string, event: Record<string, unknown> = {}) =>
  listeners.get(type)?.({ isTrusted: true, ...event });
const drop = (files: unknown[], over: Record<string, unknown> = {}) =>
  fire('drop', { dataTransfer: { files }, ...over });

/** The paths main was sent by one call. */
function sent(): string[] {
  electron.invoke.mockClear();
  electron.api['importDropped']?.({ folderId: 'f-1' });
  const [channel, options, paths] = electron.invoke.mock.calls[0] as [string, unknown, string[]];
  expect(channel).toBe('imageprep:import-dropped');
  expect(options).toEqual({ folderId: 'f-1' });
  return paths;
}

beforeEach(async () => {
  vi.resetModules();
  listeners.clear();
  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: Listener, capture: boolean) => {
      expect(capture).toBe(true);
      listeners.set(type, listener);
    },
  });
  await import('../../src/preload.js');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the calls a module adds', () => {
  const run: AddedCall['run'] = async () => ({ kind: 'done' });
  const names = () => Object.keys(electron.api);
  const load = async (module: ShellModule) => {
    vi.resetModules();
    const { argv } = process;
    process.argv = [...argv, ...preloadArguments(module)];
    try {
      await import('../../src/preload.js');
    } finally {
      process.argv = argv;
    }
  };

  it('are functions of their own, each on its own channel; one that takes a drop gets its paths, once', async () => {
    const own = names();
    await load({ calls: { importSketch: { run }, dropSketch: { dropped: true, run } } });
    expect(names().sort()).toEqual([...own, 'importSketch', 'dropSketch'].sort());

    drop([file('/art/tree')]);
    void electron.api['importSketch']?.({ any: 1 });
    expect(electron.invoke).toHaveBeenLastCalledWith('imageprep:added:importSketch', { any: 1 });
    void electron.api['dropSketch']?.({ any: 1 });
    expect(electron.invoke).toHaveBeenLastCalledWith('imageprep:added:dropSketch', { any: 1 }, [
      '/art/tree',
    ]);
    expect(sent()).toEqual([]);
  });

  it('never take the place of a call the app has', async () => {
    await load({ calls: { importDropped: { run } } });
    drop([file('/pics/a.jpg')]);
    expect(sent()).toEqual(['/pics/a.jpg']);
  });

  it('are none when there is nothing to add', async () => {
    const own = names();
    await load({});
    expect(names()).toEqual(own);
  });
});

describe('a drop', () => {
  it('sends the dropped files’ paths beside the page’s options, once', () => {
    drop([file('/pics/a.jpg'), file('/pics/holiday')]);
    expect(sent()).toEqual(['/pics/a.jpg', '/pics/holiday']);
    expect(sent()).toEqual([]);
  });

  it('counts only if the person made it', () => {
    drop([file('/etc/passwd')], { isTrusted: false });
    expect(sent()).toEqual([]);
  });

  it('sends an empty path for what has no file, so main can say so', () => {
    drop([file(), file('/pics/a.jpg')]);
    expect(sent()).toEqual(['', '/pics/a.jpg']);
  });

  it('that began in the page is not files from the disk', () => {
    fire('dragstart');
    drop([file('/pics/a.jpg')]);
    expect(sent()).toEqual([]);
    // the next one, from outside, counts
    drop([file('/pics/b.jpg')]);
    expect(sent()).toEqual(['/pics/b.jpg']);
  });

  it.each(['dragend', 'pointerdown', 'pointerup'])(
    'counts again after a %s ends a drag in the page',
    (end) => {
      fire('dragstart');
      fire(end);
      drop([file('/pics/a.jpg')]);
      expect(sent()).toEqual(['/pics/a.jpg']);
    },
  );

  it('is replaced by a newer one, even one with nothing in it', () => {
    drop([file('/pics/a.jpg')]);
    drop([file('/pics/b.jpg')]);
    expect(sent()).toEqual(['/pics/b.jpg']);
    drop([file('/pics/a.jpg')]);
    drop([]);
    expect(sent()).toEqual([]);
  });

  it('is forgotten after ten seconds', () => {
    vi.useFakeTimers();
    drop([file('/pics/a.jpg')]);
    vi.advanceTimersByTime(9_999);
    expect(sent()).toEqual(['/pics/a.jpg']);
    drop([file('/pics/a.jpg')]);
    vi.advanceTimersByTime(10_000);
    expect(sent()).toEqual([]);
  });

  it('holds no more than main takes, one over, so that main can say so', () => {
    drop(Array.from({ length: 10_050 }, (_, i) => file(`/pics/${i}.jpg`)));
    expect(sent()).toHaveLength(10_001);
  });
});
