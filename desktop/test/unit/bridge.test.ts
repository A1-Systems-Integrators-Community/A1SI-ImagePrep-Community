// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { BRIDGE_NAME, CHANNELS } from '../../src/bridge/channels';
import { COMMAND_CHANNEL } from '../../src/commands';
import { addedChannel, type AddedCall, type AddedResult } from '../../src/modules';
import {
  createBridge,
  restoreWarning,
  safeName,
  shownPath,
  type BridgeDeps,
  type IpcEventLike,
  needsSeeing,
} from '../../src/bridge/handlers';
import { callSidecar, callTransfer, engineBusy, engineWork } from '../../src/bridge/main-call';
import { PROGRESS_CHANNEL, TRANSFER_OPERATIONS } from '../../src/bridge/progress';
import {
  IMAGE_EXTENSIONS,
  isDialogPath,
  parseContext,
  parseImportImages,
} from '../../src/bridge/validate';
import { openedFiles } from '../../src/opened';
import { ENGINE_CHANNEL, START_STEPS } from '../../src/sidecar/state';
import { onSocket } from './socket';
import { limit } from '../../../engine/test/machine.mjs';

const context = { sessionToken: 'a'.repeat(43), organizationId: '1234-abcd' };
const session = { socketPath: '/no/engine', launchToken: 'L', mainToken: 'M' };
const frame = { url: 'app://imageprep/images' };
const event = (over: Partial<IpcEventLike> = {}): IpcEventLike => ({
  sender: { id: 7, mainFrame: frame },
  senderFrame: frame,
  ...over,
});

function setup(over: Partial<BridgeDeps> = {}) {
  const restart = vi.fn();
  const call = vi.fn().mockResolvedValue({ status: 500, body: {} });
  const transferCall = vi.fn().mockResolvedValue({ status: 404, body: null });
  const progress = vi.fn();
  const dialogs = {
    pickImages: vi.fn().mockResolvedValue(['/pics/a.jpg', '/pics/bad.xyz', '/pics/dup.png']),
    pickFolder: vi.fn().mockResolvedValue('/pics/holiday'),
    pickFile: vi.fn().mockResolvedValue('/art/tree.sketch'),
    confirmDrop: vi.fn().mockResolvedValue(true),
    pickExportTarget: vi.fn().mockResolvedValue('/out/lib'),
    pickLibraryFile: vi.fn().mockResolvedValue('/in/lib.imageprep'),
    pickSaveTarget: vi.fn().mockResolvedValue(null),
    pickBackup: vi.fn().mockResolvedValue('/data/backups/imageprep-20260101-000000.sqlite3'),
    confirmRestore: vi.fn().mockResolvedValue(true),
    restoreDone: vi.fn().mockResolvedValue(undefined),
    engineFailed: vi.fn().mockResolvedValue('quit'),
    pageFailed: vi.fn().mockResolvedValue('quit'),
    pageStuck: vi.fn().mockResolvedValue('wait'),
    confirmLibrary: vi.fn().mockResolvedValue(true),
    openFailed: vi.fn().mockResolvedValue(undefined),
  };
  const bridge = createBridge({
    allowedOrigins: ['app://imageprep'],
    windowId: () => 7,
    session: () => session,
    ready: async () => session,
    dialogs,
    call,
    transferCall,
    progress,
    progressMs: 1,
    dataDir: '/data',
    appFolder: '/data',
    restart,
    ...over,
  });
  return { bridge, call, dialogs, restart, transferCall, progress };
}

describe('preload', () => {
  const source = readFileSync(path.resolve(__dirname, '../../src/preload.ts'), 'utf8');
  it('repeats the channel names and the global of channels.ts', () => {
    for (const channel of Object.values(CHANNELS)) expect(source).toContain(`'${channel}'`);
    expect(source).toContain(`'${BRIDGE_NAME}'`);
  });
  it('exposes one function a channel, listens to three, sends nothing, and imports nothing local', () => {
    // And one for the calls a module adds, each on its own channel
    expect(source.match(/ipcRenderer\.invoke\(/g)).toHaveLength(Object.keys(CHANNELS).length + 1);
    expect(source).toContain('`' + addedChannel('${name}') + '`');
    expect(source.match(/ipcRenderer\.on\(/g)).toHaveLength(3);
    expect(source).toContain(`ipcRenderer.on('${ENGINE_CHANNEL}'`);
    for (const step of START_STEPS) expect(source).toContain(`'${step}'`);
    expect(source).toContain(`ipcRenderer.on('${COMMAND_CHANNEL}'`);
    expect(source).toContain(`ipcRenderer.on('${PROGRESS_CHANNEL}'`);
    for (const operation of TRANSFER_OPERATIONS) expect(source).toContain(`'${operation}'`);
    expect(source).not.toMatch(/ipcRenderer\.(send|sendSync|postMessage|sendToHost|once)\b/);
    expect(source).not.toMatch(/from '\./);
  });
});

describe('validation', () => {
  it('accepts two strings, and a folder id for images', () => {
    expect(parseContext(context)).toEqual(context);
    expect(parseImportImages({ ...context, folderId: 'f-1' })?.folderId).toBe('f-1');
    expect(parseImportImages(context)?.folderId).toBeNull();
  });
  it.each([
    null,
    'x',
    [],
    { ...context, paths: ['/etc/passwd'] },
    { ...context, path: '/etc/passwd' },
    { sessionToken: 'short', organizationId: '1' },
    { sessionToken: context.sessionToken, organizationId: '../x' },
    { sessionToken: 5, organizationId: '1' },
    { sessionToken: `${context.sessionToken}\n`, organizationId: '1' },
  ])('refuses %j', (value) => {
    expect(parseContext(value)).toBeNull();
  });
  it('refuses a bad folder id and a class instance', () => {
    expect(parseImportImages({ ...context, folderId: 5 })).toBeNull();
    expect(parseImportImages({ ...context, folderId: 'a/b' })).toBeNull();
    expect(parseContext(new (class X {})())).toBeNull();
  });
  it('takes only absolute dialog paths', () => {
    expect(isDialogPath('/a/b')).toBe(true);
    expect(isDialogPath('C:\\a\\b')).toBe(true);
    expect(isDialogPath('\\\\host\\share\\a')).toBe(true);
    for (const bad of ['a/b', '', '/a\0b', 5, `/${'x'.repeat(5000)}`]) {
      expect(isDialogPath(bad)).toBe(false);
    }
  });
});

describe('the sender', () => {
  it.each([
    ['another window', event({ sender: { id: 8, mainFrame: frame } })],
    ['no frame', event({ senderFrame: null })],
    ['a subframe', event({ senderFrame: { url: 'app://imageprep/' } })],
    [
      'another origin',
      event({
        sender: { id: 7, mainFrame: { url: 'x' } },
        senderFrame: { url: 'https://evil.test/' },
      }),
    ],
  ])('is refused from %s, before any dialog', async (_name, bad) => {
    const { bridge, dialogs, call } = setup();
    for (const run of [
      bridge.importImages,
      bridge.importFolder,
      bridge.exportLibrary,
      bridge.importLibrary,
    ]) {
      expect(await run(bad, context)).toEqual({ kind: 'error', code: 'refused' });
    }
    expect(dialogs.pickImages).not.toHaveBeenCalled();
    expect(dialogs.pickFolder).not.toHaveBeenCalled();
    expect(dialogs.pickExportTarget).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it('is refused from the wrong origin even in the main frame', async () => {
    const other = { url: 'https://evil.test/' };
    const { bridge } = setup();
    const result = await bridge.importImages(
      { sender: { id: 7, mainFrame: other }, senderFrame: other },
      context,
    );
    expect(result).toEqual({ kind: 'error', code: 'refused' });
  });
});

describe('importImages', () => {
  it('sends the dialog paths and returns counts and names, no paths', async () => {
    const { bridge, call } = setup();
    call.mockResolvedValue({
      status: 200,
      body: {
        results: [
          { index: 0, status: 'ok', id: 'a', duplicate: false },
          { index: 1, status: 'refused', code: 'unsupported_type' },
          { index: 2, status: 'ok', id: 'b', duplicate: true },
        ],
      },
    });
    const result = await bridge.importImages(event(), { ...context, folderId: 'f1' });
    expect(result).toEqual({
      kind: 'imported',
      imported: 1,
      duplicates: 1,
      refused: [{ name: 'bad.xyz', code: 'unsupported_type' }],
    });
    expect(JSON.stringify(result)).not.toContain('/pics');
    expect(call).toHaveBeenCalledWith(
      session,
      expect.objectContaining(context),
      '/api/v1/images/import/',
      {
        paths: ['/pics/a.jpg', '/pics/bad.xyz', '/pics/dup.png'],
        folder_id: 'f1',
        transfer: { id: expect.stringMatching(/^[0-9a-f-]{36}$/) },
      },
      { timeoutMs: null, maxResponse: 4 * 1024 * 1024 },
    );
  });

  it('refuses a path the page smuggled in, before the dialog opens', async () => {
    const { bridge, dialogs, call } = setup();
    const result = await bridge.importImages(event(), { ...context, paths: ['/etc/passwd'] });
    expect(result).toEqual({ kind: 'error', code: 'invalid_arguments' });
    expect(dialogs.pickImages).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it('is cancelled by an empty choice', async () => {
    const { bridge, dialogs, call } = setup();
    dialogs.pickImages.mockResolvedValue(null);
    expect(await bridge.importImages(event(), context)).toEqual({ kind: 'cancelled' });
    dialogs.pickImages.mockResolvedValue([]);
    expect(await bridge.importImages(event(), context)).toEqual({ kind: 'cancelled' });
    expect(call).not.toHaveBeenCalled();
  });

  it('refuses a relative dialog path', async () => {
    const { bridge, dialogs } = setup();
    dialogs.pickImages.mockResolvedValue(['rel/a.jpg']);
    expect(await bridge.importImages(event(), context)).toEqual({
      kind: 'error',
      code: 'invalid_arguments',
    });
  });

  // One request is checked against the session once, at its start: a lock while it runs stops nothing
  it.each([1200, 10_000])('sends %i files in one request', async (files) => {
    const { bridge, call, dialogs } = setup();
    dialogs.pickImages.mockResolvedValue(Array.from({ length: files }, (_, i) => `/p/${i}.jpg`));
    call.mockImplementation(async (_s, _c, _r, body: { paths: string[] }) => ({
      status: 200,
      body: { results: body.paths.map((_p, index) => ({ index, status: 'ok', duplicate: false })) },
    }));
    const result = await bridge.importImages(event(), context);
    expect(call).toHaveBeenCalledTimes(1);
    expect((call.mock.calls[0]![3] as { paths: string[] }).paths).toHaveLength(files);
    expect(result).toMatchObject({ kind: 'imported', imported: files });
  });

  it('refuses more than 10,000 files, and asks the engine for none of them', async () => {
    const { bridge, call, dialogs } = setup();
    dialogs.pickImages.mockResolvedValue(Array.from({ length: 10_001 }, (_, i) => `/p/${i}.jpg`));
    expect(await bridge.importImages(event(), context)).toEqual({
      kind: 'error',
      code: 'too_many_files',
    });
    expect(call).not.toHaveBeenCalled();
  });

  it.each([
    ['cancelled', { stopped: 'cancelled' }],
    ['folder_not_found', { error: { code: 'folder_not_found' } }],
    ['../../secret', {}],
  ])('counts what was tried when the engine says %s stopped it', async (stopped, end) => {
    const { bridge, call } = setup();
    call.mockResolvedValue({
      status: 200,
      body: { results: [{ index: 0, status: 'ok' }], stopped },
    });
    expect(await bridge.importImages(event(), context)).toEqual({
      kind: 'imported',
      imported: 1,
      duplicates: 0,
      refused: [],
      ...end,
    });
  });

  it('stays busy until the engine has answered a cancelled import', async () => {
    const { bridge, call } = setup();
    let answered: (value: { status: number; body: unknown }) => void = () => {};
    call.mockReturnValueOnce(new Promise((resolve) => (answered = resolve)));
    const first = bridge.importImages(event(), context);
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    expect(await bridge.importImages(event(), context)).toEqual({ kind: 'error', code: 'busy' });
    expect(await bridge.restoreBackup(event(), context)).toEqual({ kind: 'error', code: 'busy' });
    answered({ status: 200, body: { results: [], stopped: 'cancelled' } });
    expect(await first).toMatchObject({ imported: 0, stopped: 'cancelled' });
  });

  it('turns a refusal into a code, never the server message', async () => {
    const { bridge, call } = setup();
    call.mockResolvedValue({ status: 403, body: { detail: '/secret', code: 'main_process_only' } });
    expect(await bridge.importImages(event(), context)).toEqual({
      kind: 'error',
      code: 'main_process_only',
      status: 403,
    });
    call.mockResolvedValue({ status: 500, body: { code: '../../x' } });
    expect(await bridge.importImages(event(), context)).toEqual({
      kind: 'error',
      code: 'failed',
      status: 500,
    });
  });

  it('waits for an engine that is on its way, and only then sends', async () => {
    let arrive: (value: typeof session) => void = () => {};
    const { bridge, call } = setup({
      session: () => null,
      ready: () => new Promise((resolve) => (arrive = resolve)),
    });
    call.mockResolvedValue({ status: 200, body: { results: [] } });
    const importing = bridge.importImages(event(), context);
    await vi.waitFor(() => expect(arrive.length).toBe(1));
    expect(call).not.toHaveBeenCalled();
    arrive(session);
    expect(await importing).toMatchObject({ kind: 'imported' });
  });

  it('says the app is closing, or that the engine was replaced while it worked', async () => {
    const none = setup({ session: () => null, ready: async () => null });
    expect(await none.bridge.importImages(event(), context)).toEqual({
      kind: 'error',
      code: 'engine_stopped',
    });
    const down = setup();
    down.call.mockRejectedValue(new Error('ECONNREFUSED /secret'));
    expect(await down.bridge.importImages(event(), context)).toEqual({
      kind: 'error',
      code: 'engine_restarted',
    });
  });
});

describe('the library', () => {
  it('exports to the chosen file, adding the extension, and returns counts', async () => {
    const { bridge, call } = setup();
    call.mockResolvedValue({
      status: 200,
      body: { counts: { images: 3, 'bad key': 1 }, bytes: 99, missing_files: 2 },
    });
    expect(await bridge.exportLibrary(event(), context)).toEqual({
      kind: 'exported',
      counts: { images: 3 },
      bytes: 99,
      missingFiles: 2,
    });
    expect(call.mock.calls[0]?.[3]).toEqual({
      path: '/out/lib.imageprep',
      transfer: { id: expect.any(String) },
    });
    // no time limit: an export reported as failed while it runs would let a restore start over it
    expect(call.mock.calls[0]?.[4]).toEqual({ timeoutMs: null });
  });

  it('refuses extra keys, is cancelled, and returns an error code', async () => {
    const { bridge, call, dialogs } = setup();
    expect(await bridge.exportLibrary(event(), { ...context, path: '/x' })).toEqual({
      kind: 'error',
      code: 'invalid_arguments',
    });
    dialogs.pickExportTarget.mockResolvedValue(null);
    expect(await bridge.exportLibrary(event(), context)).toEqual({ kind: 'cancelled' });
    dialogs.pickExportTarget.mockResolvedValue('/out/a.imageprep');
    call.mockResolvedValue({ status: 409, body: { detail: '/out/a.imageprep', code: 'exists' } });
    expect(await bridge.exportLibrary(event(), context)).toEqual({
      kind: 'error',
      code: 'exists',
      status: 409,
    });
  });

  it('imports a chosen file and returns counts', async () => {
    const { bridge, call, dialogs } = setup();
    call.mockResolvedValue({
      status: 200,
      body: { counts: { images: 3 }, duplicates: 1, skipped: { invalid_image: 2 } },
    });
    expect(await bridge.importLibrary(event(), context)).toEqual({
      kind: 'library-imported',
      counts: { images: 3 },
      duplicates: 1,
      skipped: { invalid_image: 2 },
    });
    expect(call.mock.calls[0]?.[3]).toEqual({
      path: '/in/lib.imageprep',
      transfer: { id: expect.any(String) },
    });
    expect(call.mock.calls[0]?.[4]).toEqual({ timeoutMs: null });
    dialogs.pickLibraryFile.mockResolvedValue(null);
    expect(await bridge.importLibrary(event(), context)).toEqual({ kind: 'cancelled' });
    dialogs.pickLibraryFile.mockResolvedValue('relative');
    expect(await bridge.importLibrary(event(), context)).toEqual({
      kind: 'error',
      code: 'invalid_arguments',
    });
  });
});

describe('callSidecar', () => {
  it('sends both tokens, the session and the organization from Node http', async () => {
    let seen: Record<string, unknown> = {};
    const server = createServer((request, response) => {
      let data = '';
      request.on('data', (chunk) => (data += chunk));
      request.on('end', () => {
        seen = { ...request.headers, url: request.url, data };
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end('{"ok":true}');
      });
    });
    const socketPath = await onSocket(server);
    const answer = await callSidecar({ ...session, socketPath }, context, '/api/v1/x/', { a: 1 });
    server.close();
    expect(answer).toEqual({ status: 200, body: { ok: true } });
    expect(seen).toMatchObject({
      url: '/api/v1/x/',
      data: '{"a":1}',
      'x-imageprep-launch-token': 'L',
      'x-imageprep-main-token': 'M',
      authorization: `Bearer ${context.sessionToken}`,
      'x-organization-id': context.organizationId,
    });
  });

  it('answers a null body for text and fails for an engine that is gone', async () => {
    const server = createServer((_request, response) => response.end('nope'));
    const socketPath = await onSocket(server);
    expect(await callSidecar({ ...session, socketPath }, context, '/x/', {})).toEqual({
      status: 200,
      body: null,
    });
    server.close();
    await expect(callSidecar({ ...session, socketPath }, context, '/x/', {})).rejects.toThrow();
  });

  // Node's global agent gives a socket 5 s of silence of its own: a call with no limit must not inherit it, so this
  // answer comes later than that, on the real clock.
  it(
    'waits past the 5 s of Node’s default agent for a call without a limit',
    async () => {
      const server = createServer((_request, response) => {
        setTimeout(() => response.end('{}'), 5_500);
      });
      const socketPath = await onSocket(server);
      try {
        expect(
          await callSidecar({ ...session, socketPath }, context, '/x/', {}, { timeoutMs: null }),
        ).toEqual({ status: 200, body: {} });
      } finally {
        server.closeAllConnections();
        server.close();
      }
    },
    limit(30_000),
  );

  it('gives up on a silent call at its time limit', async () => {
    const server = createServer((_request, response) => {
      setTimeout(() => response.end('{}'), 200);
    });
    const socketPath = await onSocket(server);
    await expect(
      callSidecar({ ...session, socketPath }, context, '/x/', {}, { timeoutMs: 20 }),
    ).rejects.toThrow('timeout');
    server.closeAllConnections();
    server.close();
  });

  it('takes a larger answer where the call allows one', async () => {
    const big = JSON.stringify({ results: 'x'.repeat(2 * 1024 * 1024) });
    const server = createServer((_request, response) => response.end(big));
    const socketPath = await onSocket(server);
    const limit = { timeoutMs: null, maxResponse: 4 * 1024 * 1024 };
    const answer = await callSidecar({ ...session, socketPath }, context, '/x/', {}, limit);
    server.closeAllConnections();
    server.close();
    expect(answer.status).toBe(200);
    expect((answer.body as { results: string }).results).toHaveLength(2 * 1024 * 1024);
  });

  it('cuts off an oversized answer', async () => {
    const server = createServer((_request, response) => response.end('x'.repeat(2 * 1024 * 1024)));
    const socketPath = await onSocket(server);
    await expect(callSidecar({ ...session, socketPath }, context, '/x/', {})).rejects.toThrow();
    server.close();
  });
});

describe('importFolder', () => {
  const answer = (over: Record<string, unknown> = {}) => ({
    status: 200,
    body: {
      found: 4,
      imported: 2,
      duplicates: 1,
      refused: [{ name: 'bad.png', code: 'invalid_image' }],
      refused_total: 1,
      skipped: { symlink: 2, '../x': 1 },
      stopped: null,
      ...over,
    },
  });

  it('sends the picked folder once, and waits as long as it takes', async () => {
    const { bridge, call, dialogs } = setup();
    call.mockResolvedValue(answer());
    expect(await bridge.importFolder(event(), { ...context, folderId: 'f1' })).toEqual({
      kind: 'imported',
      imported: 2,
      duplicates: 1,
      refused: [{ name: 'bad.png', code: 'invalid_image' }],
      skipped: { symlink: 2 },
    });
    expect(dialogs.pickFolder).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]!.slice(2)).toEqual([
      '/api/v1/images/import-folder/',
      { path: '/pics/holiday', folder_id: 'f1', transfer: { id: expect.any(String) } },
      { timeoutMs: null },
    ]);
  });

  it('passes on what was not named, why it stopped, and no folder of a name', async () => {
    const { bridge, call } = setup();
    call.mockResolvedValue(
      answer({
        refused: [{ name: '/real/holiday/x.png', code: 'Bad Code' }, { name: 5 }],
        refused_total: 120,
        stopped: 'insufficient_space',
      }),
    );
    expect(await bridge.importFolder(event(), context)).toMatchObject({
      refused: [
        { name: 'x.png', code: 'failed' },
        { name: '', code: 'failed' },
      ],
      refusedMore: 118,
      error: { code: 'insufficient_space' },
    });
    expect(call.mock.calls[0]![3]).toEqual({
      path: '/pics/holiday',
      transfer: { id: expect.any(String) },
    });
  });

  it('takes no folder from the page', async () => {
    const { bridge, dialogs, call } = setup();
    for (const extra of [{ path: '/etc' }, { within: '/etc' }, { paths: ['/etc'] }]) {
      expect(await bridge.importFolder(event(), { ...context, ...extra })).toEqual({
        kind: 'error',
        code: 'invalid_arguments',
      });
    }
    expect(dialogs.pickFolder).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it('does nothing when the dialog is cancelled, and refuses a relative folder', async () => {
    const { bridge, dialogs, call } = setup();
    dialogs.pickFolder.mockResolvedValueOnce(null);
    expect(await bridge.importFolder(event(), context)).toEqual({ kind: 'cancelled' });
    dialogs.pickFolder.mockResolvedValueOnce('rel');
    expect(await bridge.importFolder(event(), context)).toEqual({
      kind: 'error',
      code: 'invalid_arguments',
    });
    expect(call).not.toHaveBeenCalled();
  });

  it('reports a refused folder by its code, and a bad or missing answer', async () => {
    const { bridge, call } = setup();
    call.mockResolvedValueOnce({
      status: 400,
      body: { code: 'folder_too_large', detail: '/secret' },
    });
    expect(await bridge.importFolder(event(), context)).toEqual({
      kind: 'error',
      code: 'folder_too_large',
      status: 400,
    });
    for (const bad of [answer({ refused: 'x' }), { status: 200, body: null }]) {
      call.mockResolvedValueOnce(bad);
      expect(await bridge.importFolder(event(), context)).toMatchObject({
        kind: 'error',
        code: 'failed',
      });
    }
    call.mockRejectedValueOnce(new Error('ECONNRESET /secret'));
    expect(await bridge.importFolder(event(), context)).toEqual({
      kind: 'error',
      code: 'engine_restarted',
    });
  });
});

describe('a cancelled call', () => {
  it('a folder import says so, and is not an error', async () => {
    const { bridge, call } = setup();
    call.mockResolvedValue({
      status: 200,
      body: { imported: 4, duplicates: 0, refused: [], refused_total: 0, stopped: 'cancelled' },
    });
    expect(await bridge.importFolder(event(), context)).toEqual({
      kind: 'imported',
      imported: 4,
      duplicates: 0,
      refused: [],
      skipped: {},
      stopped: 'cancelled',
    });
  });

  it('an export says that nothing was written', async () => {
    const { bridge, call } = setup();
    call.mockResolvedValue({ status: 409, body: { code: 'cancelled', detail: '/secret' } });
    expect(await bridge.exportLibrary(event(), context)).toEqual({ kind: 'export-cancelled' });
  });

  it('a library import returns what it had brought in', async () => {
    const { bridge, call } = setup();
    call.mockResolvedValue({
      status: 200,
      body: { counts: { images: 2 }, duplicates: 0, skipped: {}, stopped: 'cancelled' },
    });
    expect(await bridge.importLibrary(event(), context)).toEqual({
      kind: 'library-imported',
      counts: { images: 2 },
      duplicates: 0,
      skipped: {},
      stopped: 'cancelled',
    });
  });
});

describe('one call at a time', () => {
  const hold = () => {
    let release: (value: string | null) => void = () => {};
    const promise = new Promise<string | null>((resolve) => (release = resolve));
    return { promise, release };
  };

  it('is work the tray waits for, until it ends', async () => {
    const { bridge, dialogs } = setup();
    const held = hold();
    dialogs.pickExportTarget.mockReturnValue(held.promise);
    expect(bridge.working()).toBe(false);
    const running = bridge.exportLibrary(event(), context);
    expect(bridge.working()).toBe(true);
    held.release(null);
    await running;
    expect(bridge.working()).toBe(false);
  });

  it.each([
    ['importImages', 'pickImages'],
    ['importFolder', 'pickFolder'],
    ['exportLibrary', 'pickExportTarget'],
    ['importLibrary', 'pickLibraryFile'],
  ] as const)(
    '%s answers busy while a dialog is open, with no second dialog',
    async (name, dialog) => {
      const { bridge, dialogs, call } = setup();
      const gate = hold();
      (dialogs[dialog] as ReturnType<typeof vi.fn>).mockReturnValueOnce(gate.promise);
      const first = bridge[name](event(), context);
      expect(await bridge[name](event(), context)).toEqual({ kind: 'error', code: 'busy' });
      expect(dialogs[dialog]).toHaveBeenCalledTimes(1);
      gate.release(null);
      expect(await first).toEqual({ kind: 'cancelled' });
      expect(call).not.toHaveBeenCalled();
      // The flag is released: the next call opens a dialog again
      await bridge[name](event(), context);
      expect(dialogs[dialog]).toHaveBeenCalledTimes(2);
    },
  );

  it('is released after an error too, and a refused sender never sets it', async () => {
    const { bridge, dialogs } = setup();
    dialogs.pickExportTarget.mockRejectedValueOnce(new Error('dialog failed'));
    await expect(bridge.exportLibrary(event(), context)).rejects.toThrow();
    expect(await bridge.exportLibrary(event({ senderFrame: null }), context)).toEqual({
      kind: 'error',
      code: 'refused',
    });
    expect(await bridge.exportLibrary(event(), context)).toMatchObject({ kind: 'error' });
    expect(dialogs.pickExportTarget).toHaveBeenCalledTimes(2);
  });
});

const OPERATIONS = [
  ['importImages', 'pickImages', 'import-images'],
  ['importFolder', 'pickFolder', 'import-folder'],
  ['exportLibrary', 'pickExportTarget', 'export-library'],
  ['importLibrary', 'pickLibraryFile', 'import-library'],
] as const;

/** A sidecar call that answers when the test says so. */
function held() {
  let answer: (value: { status: number; body: unknown }) => void = () => {};
  let fail: (reason: Error) => void = () => {};
  const promise = new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    answer = resolve;
    fail = reject;
  });
  return { promise, answer, fail };
}

const cancelRoute = expect.stringMatching(
  /^\/api\/v1\/library\/transfers\/[0-9a-f-]{36}\/cancel\/$/,
);
const statusRoute = expect.stringMatching(/^\/api\/v1\/library\/transfers\/[0-9a-f-]{36}\/$/);
const DONE: Record<string, unknown> = {
  status: 200,
  body: { results: [], refused: [], counts: {}, skipped: {} },
};

describe('one import or export at a time', () => {
  it.each(OPERATIONS)(
    'while %s runs every other, and a restore, is busy with no dialog',
    async (name, dialog) => {
      const { bridge, dialogs, call } = setup();
      const work = held();
      call.mockReturnValueOnce(work.promise);
      const first = bridge[name](event(), context);
      await vi.waitFor(() => expect(call).toHaveBeenCalled());
      const opened = dialogs[dialog].mock.calls.length;
      for (const [other] of OPERATIONS) {
        expect(await bridge[other](event(), context)).toEqual({ kind: 'error', code: 'busy' });
      }
      expect(await bridge.restoreBackup(event(), context)).toEqual({ kind: 'error', code: 'busy' });
      for (const [, picker] of OPERATIONS) {
        expect(dialogs[picker]).toHaveBeenCalledTimes(picker === dialog ? opened : 0);
      }
      expect(dialogs.pickBackup).not.toHaveBeenCalled();
      work.answer(DONE as never);
      await first;
    },
  );

  it('a restore that is asking keeps the four out', async () => {
    const { bridge, dialogs } = setup();
    let chosen: (value: string | null) => void = () => {};
    dialogs.pickBackup.mockReturnValueOnce(new Promise((resolve) => (chosen = resolve)));
    const restoring = bridge.restoreBackup(event(), context);
    for (const [name, picker] of OPERATIONS) {
      expect(await bridge[name](event(), context)).toEqual({ kind: 'error', code: 'busy' });
      expect(dialogs[picker]).not.toHaveBeenCalled();
    }
    chosen(null);
    await restoring;
  });
});

describe('cancel', () => {
  it.each([
    ['another window', event({ sender: { id: 8, mainFrame: frame } })],
    ['a subframe', event({ senderFrame: { url: 'app://imageprep/' } })],
    [
      'another origin',
      event({
        sender: { id: 7, mainFrame: { url: 'x' } },
        senderFrame: { url: 'https://evil.test/' },
      }),
    ],
  ])('is refused from %s', async (_name, bad) => {
    const { bridge, call, transferCall } = setup();
    const work = held();
    call.mockReturnValueOnce(work.promise);
    const running = bridge.exportLibrary(event(), context);
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    expect(await bridge.cancelTransfer(bad)).toBe(false);
    expect(transferCall).not.toHaveBeenCalledWith(session, cancelRoute, 'POST');
    work.answer(DONE as never);
    await running;
  });

  it.each(OPERATIONS)(
    'tells the engine which operation %s is, by the main token alone',
    async (name) => {
      const { bridge, call, transferCall } = setup();
      transferCall.mockResolvedValue({ status: 204, body: null });
      const work = held();
      call.mockReturnValueOnce(work.promise);
      const running = bridge[name](event(), context);
      await vi.waitFor(() => expect(call).toHaveBeenCalled());
      const { id } = (call.mock.calls[0]![3] as { transfer: { id: string } }).transfer;
      expect(await bridge.cancelTransfer(event())).toBe(true);
      // no session and no organization go with it: a lock does not stop a Cancel
      expect(transferCall).toHaveBeenCalledWith(
        session,
        `/api/v1/library/transfers/${id}/cancel/`,
        'POST',
      );
      // still busy: the engine has not answered
      expect(await bridge.restoreBackup(event(), context)).toEqual({ kind: 'error', code: 'busy' });
      expect(await bridge.importImages(event(), context)).toEqual({ kind: 'error', code: 'busy' });
      work.answer(DONE as never);
      await running;
      // and once it has, there is nothing left to cancel
      transferCall.mockClear();
      expect(await bridge.cancelTransfer(event())).toBe(false);
      expect(transferCall).not.toHaveBeenCalled();
      expect(await bridge.importImages(event(), context)).not.toEqual({
        kind: 'error',
        code: 'busy',
      });
      const next = (call.mock.calls.at(-1)![3] as { transfer: { id: string } }).transfer;
      expect(next.id).not.toBe(id);
    },
  );

  it.each([
    ['importImages', 'pickImages', { kind: 'imported', imported: 0, stopped: 'cancelled' }],
    ['importFolder', 'pickFolder', { kind: 'imported', imported: 0, stopped: 'cancelled' }],
    ['exportLibrary', 'pickExportTarget', { kind: 'export-cancelled' }],
    ['importLibrary', 'pickLibraryFile', { kind: 'library-imported', stopped: 'cancelled' }],
  ] as const)('%s: one that comes before the request sends nothing', async (name, picker, end) => {
    const { bridge, call, dialogs, transferCall } = setup();
    transferCall.mockResolvedValue({ status: 204, body: null });
    let chosen: (value: never) => void = () => {};
    dialogs[picker].mockReturnValueOnce(new Promise((resolve) => (chosen = resolve)));
    const running = bridge[name](event(), context);
    await bridge.cancelTransfer(event());
    chosen((name === 'importImages' ? ['/p/a.jpg'] : '/p/thing.imageprep') as never);
    expect(await running).toMatchObject(end);
    expect(call).not.toHaveBeenCalled();
  });

  it('is told again until the engine has it', async () => {
    const { bridge, call, transferCall } = setup();
    let posts = 0;
    transferCall.mockImplementation(async (_session, _route, method) => {
      if (method === 'GET') return { status: 404, body: null };
      posts += 1;
      if (posts === 1) throw new Error('refused');
      return { status: 204, body: null };
    });
    const work = held();
    call.mockReturnValueOnce(work.promise);
    const running = bridge.exportLibrary(event(), context);
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    await bridge.cancelTransfer(event());
    await vi.waitFor(() => expect(posts).toBe(2));
    const rounds = transferCall.mock.calls.length;
    await vi.waitFor(() => expect(transferCall.mock.calls.length).toBeGreaterThan(rounds + 3));
    expect(posts).toBe(2);
    work.answer({ status: 409, body: { code: 'cancelled' } });
    expect(await running).toEqual({ kind: 'export-cancelled' });
  });
});

describe('progress', () => {
  it('tells which of the four, how many and of how many, once each, then that nothing runs', async () => {
    const { bridge, call, transferCall, progress } = setup();
    let status = { done: 0, total: null as number | null, cancelling: false, name: 'secret.png' };
    transferCall.mockImplementation(async () => ({ status: 200, body: status }));
    const work = held();
    call.mockReturnValueOnce(work.promise);
    const running = bridge.importFolder(event(), context);
    await vi.waitFor(() => expect(progress).toHaveBeenCalledTimes(1));
    status = { ...status, done: 3 };
    await vi.waitFor(() => expect(progress).toHaveBeenCalledTimes(2));
    status = { ...status, done: 1, total: 8 };
    await vi.waitFor(() => expect(progress).toHaveBeenCalledTimes(3));
    expect(transferCall).toHaveBeenCalledWith(session, statusRoute, 'GET');
    work.answer(DONE as never);
    await running;
    expect(progress.mock.calls.map((args) => args[0])).toEqual([
      { operation: 'import-folder', done: 0, total: null },
      { operation: 'import-folder', done: 3, total: null },
      { operation: 'import-folder', done: 1, total: 8 },
      null,
    ]);
  });

  it('says nothing for an answer that is not progress, or for one that comes after the end', async () => {
    const { bridge, call, transferCall, progress } = setup();
    const late = held();
    transferCall
      .mockResolvedValueOnce({ status: 200, body: { done: 'x', total: 1 } })
      .mockResolvedValueOnce({ status: 500, body: { done: 1, total: 1 } })
      .mockRejectedValueOnce(new Error('gone'))
      .mockReturnValue(late.promise);
    const work = held();
    call.mockReturnValueOnce(work.promise);
    const running = bridge.exportLibrary(event(), context);
    await vi.waitFor(() => expect(transferCall).toHaveBeenCalledTimes(4));
    work.answer(DONE as never);
    await running;
    late.answer({ status: 200, body: { done: 5, total: 5 } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(progress.mock.calls.map((args) => args[0])).toEqual([
      { operation: 'export-library', done: 0, total: null },
      null,
    ]);
  });

  it('is nothing for a dialog that was closed', async () => {
    const { bridge, dialogs, progress } = setup();
    dialogs.pickFolder.mockResolvedValue(null);
    await bridge.importFolder(event(), context);
    expect(progress).not.toHaveBeenCalled();
  });

  it('counts the pictures that were there already', async () => {
    const { bridge, call } = setup();
    call.mockResolvedValueOnce({
      status: 200,
      body: {
        results: [
          { index: 0, status: 'present', id: 'a' },
          { index: 1, status: 'present', id: 'b' },
          { index: 2, status: 'ok', id: 'c', duplicate: false },
        ],
        stopped: null,
      },
    });
    expect(await bridge.importImages(event(), context)).toEqual({
      kind: 'imported',
      imported: 1,
      duplicates: 0,
      alreadyPresent: 2,
      refused: [],
    });
    call.mockResolvedValueOnce({
      status: 200,
      body: { imported: 0, duplicates: 0, already_present: 4, refused: [], refused_total: 0 },
    });
    expect(await bridge.importFolder(event(), context)).toMatchObject({ alreadyPresent: 4 });
  });
});

describe('callTransfer', () => {
  it.each(['GET', 'POST'] as const)(
    'sends %s with the two tokens and no session',
    async (method) => {
      let seen: Record<string, unknown> = {};
      const server = createServer((request, response) => {
        seen = { ...request.headers, url: request.url, method: request.method };
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end('{"done":1,"total":2}');
      });
      const socketPath = await onSocket(server);
      const answer = await callTransfer({ ...session, socketPath }, '/api/v1/x/', method);
      server.close();
      expect(answer).toEqual({ status: 200, body: { done: 1, total: 2 } });
      expect(seen).toMatchObject({
        url: '/api/v1/x/',
        method,
        'x-imageprep-launch-token': 'L',
        'x-imageprep-main-token': 'M',
      });
      expect(seen).not.toHaveProperty('authorization');
      expect(seen).not.toHaveProperty('x-organization-id');
      expect(seen['content-length']).toBe(method === 'POST' ? '0' : undefined);
      expect(seen).not.toHaveProperty('transfer-encoding');
    },
  );
});

describe('a call a module adds', () => {
  const answer = { kind: 'sketched', name: 'tree' };

  it('is given what the page sent and the tools, for the app’s own page alone', async () => {
    const run = vi.fn<AddedCall['run']>().mockResolvedValue(answer);
    const { bridge, call, dialogs } = setup({ module: { calls: { importSketch: { run } } } });
    const importSketch = bridge.added.importSketch!;
    await expect(importSketch(event({ senderFrame: null }), context)).resolves.toEqual({
      kind: 'error',
      code: 'refused',
    });
    expect(run).not.toHaveBeenCalled();

    // Paths the page sends itself are nobody's drop
    await expect(importSketch(event(), context, ['/etc/passwd'])).resolves.toEqual(answer);
    expect(run).toHaveBeenCalledExactlyOnceWith(expect.anything(), context, undefined);

    const tools = run.mock.calls[0]![0];
    const ask = { title: 'Sketch', filters: [], folder: 'sketches', home: 'documents' };
    await expect(tools.pickFile(ask)).resolves.toBe('/art/tree.sketch');
    expect(dialogs.pickFile).toHaveBeenCalledWith(ask);
    dialogs.confirmDrop.mockResolvedValue(false);
    await expect(tools.confirmNetwork('//nas/art\u202e')).resolves.toBe(false);
    expect(dialogs.confirmDrop).toHaveBeenCalledWith('network', ['//nas/art']);
    call.mockResolvedValue({ status: 201, body: { id: 's' } });
    await expect(tools.send(context, '/api/v1/sketches/', { a: 1 })).resolves.toMatchObject({
      status: 201,
    });
    expect(call).toHaveBeenCalledWith(session, context, '/api/v1/sketches/', { a: 1 });
  });

  it('gets what was dropped only when it says so', async () => {
    const run = vi.fn<AddedCall['run']>().mockResolvedValue(answer);
    const { bridge } = setup({ module: { calls: { dropSketch: { dropped: true, run } } } });
    await bridge.added.dropSketch!(event(), context, ['/art/tree']);
    await bridge.added.dropSketch!(event(), context);
    expect(run.mock.calls.map((args) => args[2])).toEqual([['/art/tree'], []]);
  });

  it('runs alone, shows no progress and takes no Cancel, and leaves a new page nothing to ask for', async () => {
    let end: (value: AddedResult) => void = () => {};
    const run = () => new Promise<AddedResult>((resolve) => (end = resolve));
    const { bridge, progress } = setup({ module: { calls: { importSketch: { run } } } });
    const running = bridge.added.importSketch!(event(), context);
    expect(bridge.working()).toBe(true);
    await expect(bridge.importImages(event(), context)).resolves.toMatchObject({ code: 'busy' });
    await expect(bridge.cancelTransfer(event())).resolves.toBe(false);
    bridge.pageGone();
    end(answer);
    await expect(running).resolves.toEqual(answer);
    expect(progress).not.toHaveBeenCalled();
    await expect(bridge.resumeTransfer(event())).resolves.toBeNull();
  });

  it('is there only when a module adds it', () => {
    expect(setup().bridge.added).toEqual({});
  });
});

describe('resumeTransfer', () => {
  /** An export that the engine answers when the test says so. */
  async function running() {
    const world = setup();
    let answer: (value: unknown) => void = () => {};
    world.call.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const first = world.bridge.exportLibrary(event(), context);
    await vi.waitFor(() => expect(world.call).toHaveBeenCalled());
    return { ...world, first, end: () => answer({ status: 200, body: { counts: {}, bytes: 5 } }) };
  }
  const ended = {
    operation: 'export-library',
    result: { kind: 'exported', counts: {}, bytes: 5, missingFiles: 0 },
  };

  it('tells the new page how far it is, then how it ended, once', async () => {
    const { bridge, progress, first, end } = await running();
    bridge.pageGone();
    progress.mockClear();
    const resumed = bridge.resumeTransfer(event());
    expect(progress).toHaveBeenCalledWith({ operation: 'export-library', done: 0, total: null });
    end();
    await expect(resumed).resolves.toEqual(ended);
    await first;
    await expect(bridge.resumeTransfer(event())).resolves.toBeNull();
  });

  it('keeps the result of one that ended with no page to hear it', async () => {
    const { bridge, first, end } = await running();
    bridge.pageGone();
    end();
    await first;
    bridge.pageGone(); // the reload itself
    await expect(bridge.resumeTransfer(event({ senderFrame: null }))).resolves.toBeNull();
    await expect(bridge.resumeTransfer(event())).resolves.toEqual(ended);
  });

  it('has nothing for a page that is still there, or a closed dialog', async () => {
    const { bridge, first, end } = await running();
    await expect(bridge.resumeTransfer(event())).resolves.toBeNull();
    end();
    await first;

    const closed = setup();
    closed.dialogs.pickExportTarget.mockResolvedValue(null);
    const export_ = closed.bridge.exportLibrary(event(), context);
    closed.bridge.pageGone();
    await export_;
    await expect(closed.bridge.resumeTransfer(event())).resolves.toBeNull();
  });
});

describe('a result that has to be seen', () => {
  const imported = { kind: 'imported', imported: 1, duplicates: 0, refused: [] } as const;

  it.each([
    [{ kind: 'error', code: 'unwritable' }, true],
    [{ ...imported, refused: [{ name: 'a.jpg', code: 'invalid_image' }] }, true],
    [{ ...imported, refusedMore: 2 }, true],
    [{ ...imported, error: { code: 'locked' } }, true],
    [{ ...imported, stopped: 'cancelled' }, true],
    [{ ...imported, skipped: { unsupported: 3 } }, false],
    [
      { kind: 'library-imported', counts: {}, duplicates: 0, skipped: {}, stopped: 'cancelled' },
      true,
    ],
    [{ kind: 'library-imported', counts: {}, duplicates: 0, skipped: {} }, false],
    [{ kind: 'exported', counts: {}, bytes: 1, missingFiles: 1 }, true],
    [{ kind: 'exported', counts: {}, bytes: 1, missingFiles: 0 }, false],
    [{ kind: 'saved', bytes: 1 }, false],
    [{ kind: 'cancelled' }, false],
  ] as const)('%#', (result, seen) => {
    expect(needsSeeing(result as never)).toBe(seen);
  });

  it('is told while the work still counts, so the app can’t quit over it', async () => {
    const counted: boolean[] = [];
    const unseen = vi.fn(() => counted.push(bridge.working()));
    const { bridge, call } = setup({ unseen });
    call.mockResolvedValue({ status: 507, body: { code: 'insufficient_space' } });
    await bridge.exportLibrary(event(), context);
    expect(counted).toEqual([true]);
  });
});

describe('a library file the system gave the app', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'imageprep-given-'));
  const file = path.join(dir, 'Holiday.imageprep');
  const imported = { status: 200, body: { counts: { images: 3 }, duplicates: 1, skipped: {} } };
  const opening = (over: Partial<BridgeDeps> = {}) => {
    writeFileSync(file, Buffer.alloc(100));
    const opened = openedFiles({ offer: () => {}, log: () => {} });
    const made = setup({ opened, ...over });
    made.call.mockResolvedValue(imported);
    return { ...made, opened };
  };
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('is asked about by its name, folder and size, then imported by main; the page hears counts', async () => {
    const { bridge, opened, dialogs, call } = opening({ profile: 'Anna' });
    opened.arrive(path.join(dir, 'first.imageprep'));
    opened.arrive(file);
    expect(await bridge.importOpened(event(), context)).toEqual({
      kind: 'library-imported',
      counts: { images: 3 },
      duplicates: 1,
      skipped: {},
    });
    expect(dialogs.confirmLibrary).toHaveBeenCalledWith({
      name: 'Holiday.imageprep',
      folder: shownPath(dir),
      bytes: 100,
      others: 1,
      profile: 'Anna',
    });
    expect(call.mock.calls[0]?.slice(2, 4)).toEqual([
      '/api/v1/library/import/',
      { path: file, transfer: { id: expect.any(String) as string } },
    ]);
    // Asked about once, imported once: the page can't have it again
    expect(await bridge.importOpened(event(), context)).toEqual({ kind: 'cancelled' });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('is nothing to a page that asks with none there, that may not ask, or that names one', async () => {
    const { bridge, opened, dialogs, call } = opening();
    expect(await bridge.importOpened(event(), context)).toEqual({ kind: 'cancelled' });
    opened.arrive(file);
    const frameless = event({ senderFrame: null });
    expect(await bridge.importOpened(frameless, context)).toMatchObject({ code: 'refused' });
    const named = await bridge.importOpened(event(), { ...context, path: file });
    expect(named).toMatchObject({ code: 'invalid_arguments' });
    expect(opened.waits()).toBe(true);
    expect(dialogs.confirmLibrary).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it('is left at a Cancel, which the page isn’t told of', async () => {
    const { bridge, opened, dialogs, call } = opening();
    dialogs.confirmLibrary.mockResolvedValue(false);
    opened.arrive(file);
    expect(await bridge.importOpened(event(), context)).toEqual({ kind: 'cancelled' });
    expect(call).not.toHaveBeenCalled();
    // And the next one, at once, isn't even asked about
    opened.arrive(file);
    expect(opened.waits()).toBe(false);
  });

  it('is not imported when another was put in its place during the question', async () => {
    const { bridge, opened, dialogs, call } = opening();
    dialogs.confirmLibrary.mockImplementation(async () => {
      writeFileSync(file, Buffer.alloc(101));
      return true;
    });
    opened.arrive(file);
    expect(await bridge.importOpened(event(), context)).toEqual({ kind: 'cancelled' });
    expect(dialogs.openFailed).toHaveBeenCalledWith('Holiday.imageprep', 'changed');
    expect(call).not.toHaveBeenCalled();
  });

  it('is said to be gone, before any question', async () => {
    const { bridge, opened, dialogs } = opening();
    opened.arrive(path.join(dir, 'gone.imageprep'));
    expect(await bridge.importOpened(event(), context)).toEqual({ kind: 'cancelled' });
    expect(dialogs.openFailed).toHaveBeenCalledWith('gone.imageprep', 'missing');
    expect(dialogs.confirmLibrary).not.toHaveBeenCalled();
  });

  it('on a server is asked about before anything looks at it', async () => {
    const share = '\\\\server\\share\\Holiday.imageprep';
    const opened = openedFiles({ offer: () => {}, log: () => {}, platform: 'win32' });
    const { bridge, dialogs } = opening({ opened });
    dialogs.confirmDrop.mockResolvedValue(false);
    opened.arrive(share);
    expect(await bridge.importOpened(event(), context)).toEqual({ kind: 'cancelled' });
    expect(dialogs.confirmDrop).toHaveBeenCalledWith('network', ['\\\\server\\share']);
    expect(dialogs.openFailed).not.toHaveBeenCalled();
    expect(dialogs.confirmLibrary).not.toHaveBeenCalled();
  });

  it('that comes while something else runs is said so, once, and not kept', async () => {
    const { bridge, opened, dialogs, call } = opening();
    expect(bridge.refuseOpened()).toBe(false);
    let end: (answer: unknown) => void = () => {};
    call.mockReturnValue(new Promise((resolve) => (end = resolve)));
    const running = bridge.exportLibrary(event(), context);
    opened.arrive(file);
    expect(await bridge.importOpened(event(), context)).toEqual({ kind: 'cancelled' });
    expect(dialogs.openFailed.mock.calls).toEqual([['Holiday.imageprep', 'busy']]);
    expect(bridge.refuseOpened()).toBe(true);
    expect(dialogs.openFailed).toHaveBeenCalledTimes(1);
    end({ status: 200, body: { counts: {}, bytes: 1, missing_files: 0 } });
    await running;
    expect(opened.waits()).toBe(false);
    // As they were told: once that is done
    opened.arrive(file);
    expect(opened.waits()).toBe(true);
  });

  it('is named as the last part of its path, with nothing in it that isn’t seen', async () => {
    const hidden = [0xad, 0x2060, 0x3164, 0xfe0f, 0xe0041, 0x202e, 0x200b];
    const name = `Hol${hidden.map((code) => String.fromCodePoint(code)).join('')}iday.imageprep`;
    const odd = path.join(dir, name);
    writeFileSync(odd, Buffer.alloc(100));
    const { bridge, opened, dialogs } = opening();
    opened.arrive(odd);
    await bridge.importOpened(event(), context);
    expect(dialogs.confirmLibrary.mock.calls[0]?.[0]).toMatchObject({ name: 'Holiday.imageprep' });
    if (process.platform === 'win32') return;
    // Elsewhere a backslash is a letter like any other, and hides nothing before it
    opened.arrive(path.join(dir, 'evil\\nice.imageprep'));
    await bridge.importOpened(event(), context);
    expect(dialogs.openFailed).toHaveBeenCalledWith('evil\\nice.imageprep', 'missing');
  });
});

describe('engineBusy', () => {
  const answers = (status: number, body: unknown) => vi.fn().mockResolvedValue({ status, body });

  it.each([true, false])('says what the engine says: %s', async (busy) => {
    const ask = answers(200, { busy });
    await expect(engineBusy(session, ask)).resolves.toBe(busy);
    expect(ask).toHaveBeenCalledWith(session, '/api/v1/library/busy/', 'GET');
  });

  it.each([
    ['a refusal', answers(403, { busy: false })],
    ['another body', answers(200, { busy: 'no' })],
    ['no body', answers(200, null)],
    ['no answer', vi.fn().mockRejectedValue(new Error('gone'))],
  ])('can’t say after %s', async (_name, ask) => {
    await expect(engineBusy(session, ask)).resolves.toBeNull();
  });

  it.each([
    [0.4, 0.4],
    [null, null],
    [1.5, null],
    ['half', null],
  ])('takes a share of %s as %s', async (progress, taken) => {
    const ask = answers(200, { busy: true, progress });
    await expect(engineWork(session, ask)).resolves.toEqual({ busy: true, progress: taken });
  });

  it('can’t say with no engine', async () => {
    const ask = answers(200, { busy: true });
    await expect(engineBusy(null, ask)).resolves.toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('restoreWarning', () => {
  it('says the password and recovery code go back too', () => {
    const text = restoreWarning('imageprep-20260101-000000.sqlite3');
    expect(text).toContain('imageprep-20260101-000000.sqlite3');
    expect(text).toMatch(/password and recovery code/);
  });
});

describe('restoreBackup', () => {
  const file = '/data/backups/imageprep-20260101-000000.sqlite3';

  it('asks, sends the dialog path, says it worked and restarts', async () => {
    const { bridge, call, dialogs, restart } = setup();
    call.mockResolvedValue({ status: 200, body: { restored: true } });
    expect(await bridge.restoreBackup(event(), context)).toEqual({ kind: 'restored' });
    expect(dialogs.pickBackup).toHaveBeenCalledWith(path.join('/data', 'backups'));
    expect(dialogs.confirmRestore).toHaveBeenCalledWith('imageprep-20260101-000000.sqlite3');
    expect(call).toHaveBeenCalledWith(session, context, '/api/v1/library/restore/', { path: file });
    expect(dialogs.restoreDone).toHaveBeenCalledWith(true);
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['restore_failed', { status: 500, body: { code: 'restore_failed' } }, 500],
    ['an unreadable 500', { status: 500, body: null }, 500],
  ])('restarts after %s', async (_name, answer, status) => {
    const { bridge, call, dialogs, restart } = setup();
    call.mockResolvedValue(answer);
    expect(await bridge.restoreBackup(event(), context)).toEqual({
      kind: 'error',
      code: 'restore_failed',
      status,
    });
    expect(dialogs.restoreDone).toHaveBeenCalledWith(false);
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('restarts when the engine never answers, and even if the notice fails', async () => {
    const { bridge, call, dialogs, restart } = setup();
    call.mockRejectedValue(new Error('socket hang up'));
    dialogs.restoreDone.mockRejectedValue(new Error('window gone'));
    await expect(bridge.restoreBackup(event(), context)).rejects.toThrow('window gone');
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('does not restart after a refusal that stopped nothing', async () => {
    const { bridge, call, restart } = setup();
    call.mockResolvedValue({ status: 409, body: { code: 'schema_too_new' } });
    expect(await bridge.restoreBackup(event(), context)).toEqual({
      kind: 'error',
      code: 'schema_too_new',
      status: 409,
    });
    expect(restart).not.toHaveBeenCalled();
  });

  it('does nothing when the user cancels either dialog, or the app is closing', async () => {
    const { bridge, call, dialogs, restart } = setup();
    dialogs.pickBackup.mockResolvedValueOnce(null);
    expect(await bridge.restoreBackup(event(), context)).toEqual({ kind: 'cancelled' });
    dialogs.confirmRestore.mockResolvedValueOnce(false);
    expect(await bridge.restoreBackup(event(), context)).toEqual({ kind: 'cancelled' });
    expect(call).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
    const closing = setup({ session: () => null, ready: async () => null });
    expect(await closing.bridge.restoreBackup(event(), context)).toEqual({
      kind: 'error',
      code: 'engine_stopped',
    });
    expect(closing.restart).not.toHaveBeenCalled();
  });

  it('refuses another sender, junk and a path from the page', async () => {
    const { bridge, dialogs } = setup();
    expect(await bridge.restoreBackup(event({ senderFrame: null }), context)).toMatchObject({
      code: 'refused',
    });
    expect(await bridge.restoreBackup(event(), { ...context, path: file })).toMatchObject({
      code: 'invalid_arguments',
    });
    expect(dialogs.pickBackup).not.toHaveBeenCalled();
  });

  it('runs alone: busy during another library call, and they are busy during it', async () => {
    const { bridge, dialogs } = setup();
    let release: (value: null) => void = () => {};
    dialogs.pickExportTarget.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const exporting = bridge.exportLibrary(event(), context);
    expect(await bridge.restoreBackup(event(), context)).toMatchObject({ code: 'busy' });
    release(null);
    await exporting;

    dialogs.pickBackup.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const restoring = bridge.restoreBackup(event(), context);
    expect(await bridge.restoreBackup(event(), context)).toMatchObject({ code: 'busy' });
    expect(await bridge.importLibrary(event(), context)).toMatchObject({ code: 'busy' });
    release(null);
    expect(await restoring).toEqual({ kind: 'cancelled' });
  });
});

describe('safeName', () => {
  const chars = (...codes: number[]) => codes.map((code) => String.fromCharCode(code)).join('');

  it('keeps the file name only, without a folder', () => {
    expect(safeName('/a/b/photo.jpg')).toBe('photo.jpg');
    expect(safeName('C:\\a\\photo.jpg')).toBe('photo.jpg');
  });

  it('strips controls, C1, zero-width, direction, bidi and BOM characters', () => {
    const hidden = [
      0x00, 0x09, 0x1f, 0x7f, 0x80, 0x9f, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b,
      0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff,
    ];
    for (const code of hidden) {
      expect(safeName(`/x/a${chars(code)}b.jpg`)).toBe('ab.jpg');
    }
    // A trick name: the extension reordered by an override
    expect(safeName(`/x/photo${chars(0x202e)}gpj.exe`)).toBe('photogpj.exe');
  });

  it('keeps ordinary non-ASCII names and limits the length', () => {
    expect(safeName('/x/写真 é.png')).toBe('写真 é.png');
    expect(safeName(`/x/${'a'.repeat(400)}`)).toHaveLength(255);
  });
});

/** A path of these tests as Windows writes it: `C:\\pics\\a.jpg`, `\\\\nas\\photos\\a.jpg`. */
const asWindows = (file: string): string =>
  `${file.startsWith('//') || !file.startsWith('/') ? '' : 'C:'}${file.replaceAll('/', '\\')}`;

const oneFile = { status: 200, body: { results: [{ index: 0, status: 'ok' }] } };
const folderAnswer = (over: Record<string, unknown> = {}) => ({
  status: 200,
  body: { imported: 2, duplicates: 0, refused: [], refused_total: 0, skipped: {}, ...over },
});

// Both systems' paths on every system: a drop that only Windows gets wrong shows here too
describe.each([
  ['linux', (file: string) => file],
  ['win32', asWindows],
] as const)('import of a drop, by the paths of %s', (platform, at) => {
  const isFolder = async (file: string) => file.endsWith('dir');

  const run = (
    bridge: ReturnType<typeof setup>['bridge'],
    dropped: unknown,
    options: unknown = context,
  ) => bridge.importDropped(event(), options, dropped);

  it('sends files in one request and asks nothing', async () => {
    const { bridge, call, dialogs } = setup({ isFolder, platform });
    call.mockResolvedValue(oneFile);
    await expect(
      run(bridge, [at('/pics/a.jpg')], { ...context, folderId: 'f-1' }),
    ).resolves.toEqual({
      kind: 'imported',
      imported: 1,
      duplicates: 0,
      refused: [],
    });
    expect(dialogs.confirmDrop).not.toHaveBeenCalled();
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[2]).toBe('/api/v1/images/import/');
    expect(call.mock.calls[0]?.[3]).toMatchObject({ paths: [at('/pics/a.jpg')], folder_id: 'f-1' });
  });

  it('confirms folders, then imports the files and each folder, and adds up the counts', async () => {
    const { bridge, call, dialogs } = setup({ isFolder, platform });
    call
      .mockResolvedValueOnce(oneFile)
      .mockResolvedValueOnce(
        folderAnswer({ skipped: { symlink: 1 }, already_present: 3, duplicates: 1 }),
      )
      .mockResolvedValueOnce(
        folderAnswer({
          skipped: { symlink: 2 },
          refused: [{ name: 'x.png', code: 'invalid_image' }],
          refused_total: 1,
        }),
      );
    await expect(
      run(bridge, [at('/pics/a.jpg'), at('/pics/one-dir'), at('/pics/two-dir')]),
    ).resolves.toEqual({
      kind: 'imported',
      imported: 5,
      duplicates: 1,
      refused: [{ name: 'x.png', code: 'invalid_image' }],
      alreadyPresent: 3,
      skipped: { symlink: 3 },
    });
    expect(dialogs.confirmDrop).toHaveBeenCalledWith('folders', [
      at('/pics/one-dir'),
      at('/pics/two-dir'),
    ]);
    const ids = call.mock.calls.map((c) => (c[3] as { transfer: { id: string } }).transfer.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('imports nothing when the folders are not confirmed, files included', async () => {
    const { bridge, call, dialogs } = setup({ isFolder, platform });
    dialogs.confirmDrop.mockResolvedValue(false);
    await expect(run(bridge, [at('/pics/a.jpg'), at('/pics/one-dir')])).resolves.toEqual({
      kind: 'cancelled',
    });
    expect(call).not.toHaveBeenCalled();
  });

  it.each([
    ['\\\\host\\share\\a.jpg', '\\\\host\\share'],
    [at('//host/share/a.jpg'), at('//host/share')],
  ])('asks about the location of %s before anything looks at it', async (network, location) => {
    const looked = vi.fn().mockResolvedValue(false);
    const { bridge, call, dialogs } = setup({ isFolder: looked, platform });
    dialogs.confirmDrop.mockResolvedValue(false);
    await expect(run(bridge, [at('/pics/a.jpg'), network])).resolves.toEqual({ kind: 'cancelled' });
    expect(dialogs.confirmDrop).toHaveBeenCalledWith('network', [location]);
    expect(looked).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, 'nothing_dropped'],
    [[], 'nothing_dropped'],
    [at('/pics/a.jpg'), 'nothing_dropped'],
    [[at('pics/a.jpg')], 'invalid_arguments'],
    [[5], 'invalid_arguments'],
    [Array.from({ length: 10_001 }, () => at('/a.jpg')), 'too_many_files'],
    [Array.from({ length: 11 }, (_, i) => at(`/pics/${i}-dir`)), 'too_many_folders'],
    [Array.from({ length: 11 }, (_, i) => at(`//host${i}/share/a.jpg`)), 'too_many_locations'],
    [[at('/pics/./././a-dir')], 'invalid_arguments'],
    [[at('/pics/a/../../etc')], 'invalid_arguments'],
    [[''], 'nothing_dropped'],
  ])('refuses %#', async (dropped, code) => {
    const { bridge, call } = setup({ isFolder, platform });
    await expect(run(bridge, dropped)).resolves.toEqual({ kind: 'error', code });
    expect(call).not.toHaveBeenCalled();
  });

  it('refuses a path in the page’s own options, and another sender', async () => {
    const { bridge, call } = setup({ isFolder, platform });
    await expect(
      run(bridge, [at('/a.jpg')], { ...context, paths: [at('/b.jpg')] }),
    ).resolves.toEqual({
      kind: 'error',
      code: 'invalid_arguments',
    });
    await expect(
      bridge.importDropped(event({ senderFrame: null }), context, [at('/a.jpg')]),
    ).resolves.toEqual({ kind: 'error', code: 'refused' });
    expect(call).not.toHaveBeenCalled();
  });

  it('confirms each network location once, then every folder, the network ones too', async () => {
    const { bridge, dialogs, call } = setup({ isFolder, platform });
    call.mockResolvedValue(oneFile);
    await run(bridge, [
      at('//nas/photos/a.jpg'),
      at('//nas/photos/b.jpg'),
      at('//nas/photos/trip-dir'),
    ]);
    expect(vi.mocked(dialogs.confirmDrop).mock.calls).toEqual([
      ['network', [at('//nas/photos')]],
      ['folders', [at('//nas/photos/trip-dir')]],
    ]);
  });

  it('goes on to the next folder when one is refused, and names it', async () => {
    const { bridge, call } = setup({ isFolder, platform });
    call
      .mockResolvedValueOnce({ status: 400, body: { code: 'folder_too_large' } })
      .mockResolvedValueOnce({
        status: 200,
        body: { imported: 2, duplicates: 0, refused: [], refused_total: 0, skipped: {} },
      });
    await expect(run(bridge, [at('/pics/big-dir'), at('/pics/small-dir')])).resolves.toMatchObject({
      kind: 'imported',
      imported: 2,
      refused: [{ name: 'big-dir', code: 'folder_too_large' }],
    });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('counts what had no file on this computer', async () => {
    const { bridge, call } = setup({ isFolder, platform });
    call.mockResolvedValue(oneFile);
    await expect(run(bridge, ['', at('/pics/a.jpg'), ''])).resolves.toMatchObject({
      imported: 1,
      skipped: { not_on_disk: 2 },
    });
  });

  it('keeps what is in when a later part fails, and says why', async () => {
    const { bridge, call } = setup({ isFolder, platform });
    call
      .mockResolvedValueOnce(oneFile)
      .mockResolvedValueOnce({ status: 401, body: { code: 'locked' } });
    await expect(run(bridge, [at('/pics/a.jpg'), at('/pics/one-dir')])).resolves.toEqual({
      kind: 'imported',
      imported: 1,
      duplicates: 0,
      refused: [],
      error: { code: 'locked' },
    });
  });

  it('answers the error alone when the first part fails', async () => {
    const { bridge, call } = setup({ isFolder, platform });
    call.mockResolvedValue({ status: 401, body: { code: 'locked' } });
    await expect(run(bridge, [at('/pics/a.jpg')])).resolves.toEqual({
      kind: 'error',
      code: 'locked',
      status: 401,
    });
  });

  it('stops at a part the engine stopped', async () => {
    const { bridge, call } = setup({ isFolder, platform });
    call.mockResolvedValue(folderAnswer({ stopped: 'folder_not_found' }));
    await expect(run(bridge, [at('/pics/one-dir'), at('/pics/two-dir')])).resolves.toMatchObject({
      error: { code: 'folder_not_found' },
    });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('a Cancel between two parts sends no further request', async () => {
    const { bridge, call } = setup({ isFolder, platform });
    call.mockImplementationOnce(async () => {
      await bridge.cancelTransfer(event());
      return oneFile;
    });
    await expect(run(bridge, [at('/pics/a.jpg'), at('/pics/one-dir')])).resolves.toMatchObject({
      imported: 1,
      stopped: 'cancelled',
    });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('runs alone, like the other imports', async () => {
    const { bridge, dialogs } = setup({ isFolder, platform });
    dialogs.confirmDrop.mockReturnValue(new Promise(() => {}));
    void run(bridge, [at('/pics/one-dir')]);
    await expect(run(bridge, [at('/pics/a.jpg')])).resolves.toEqual({
      kind: 'error',
      code: 'busy',
    });
  });
});

describe('a drop on Windows', () => {
  const isFolder = async (file: string) => file.endsWith('photos');

  // Explorer names a share without the separator that Windows' own normal form ends in
  it('takes a whole share, as Explorer drops it, and asks about it first', async () => {
    const { bridge, call, dialogs } = setup({ isFolder, platform: 'win32' });
    call.mockResolvedValue(folderAnswer());
    const share = '\\\\nas\\photos';
    await expect(bridge.importDropped(event(), context, [share])).resolves.toMatchObject({
      kind: 'imported',
      imported: 2,
    });
    expect(dialogs.confirmDrop.mock.calls).toEqual([
      ['network', [share]],
      ['folders', [share]],
    ]);
    expect(call.mock.calls[0]?.[3]).toMatchObject({ path: share });
  });

  it.each([
    'C:/pics/a.jpg',
    '//nas/photos/a.jpg',
    '\\\\nas\\photos\\.\\a.jpg',
    'C:\\pics\\\\a.jpg',
    'C:a.jpg',
  ])('refuses %s, which Windows does not write', async (file) => {
    const { bridge, call, dialogs } = setup({ isFolder, platform: 'win32' });
    await expect(bridge.importDropped(event(), context, [file])).resolves.toEqual({
      kind: 'error',
      code: 'invalid_arguments',
    });
    expect(dialogs.confirmDrop).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });
});

describe('a drop on this system', () => {
  it('tells a folder from a file on disk, and takes a link for a file', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'imageprep-drop-'));
    try {
      mkdirSync(path.join(root, 'folder'));
      writeFileSync(path.join(root, 'a.jpg'), 'x');
      symlinkSync(path.join(root, 'folder'), path.join(root, 'link'), 'junction');
      const { bridge, call } = setup();
      call.mockResolvedValue(oneFile);
      await bridge.importDropped(event(), context, [
        path.join(root, 'a.jpg'),
        path.join(root, 'link'),
        path.join(root, 'gone'),
      ]);
      expect(call).toHaveBeenCalledTimes(1);
      expect(call.mock.calls[0]?.[2]).toBe('/api/v1/images/import/');
      call.mockClear().mockResolvedValue(folderAnswer());
      await bridge.importDropped(event(), context, [path.join(root, 'folder')]);
      expect(call.mock.calls[0]?.[2]).toBe('/api/v1/images/import-folder/');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('offers the picture types the engine takes, and no other', () => {
    const scan = readFileSync(
      path.resolve(__dirname, '../../../engine/packages/library-api/src/folder-scan.ts'),
      'utf8',
    );
    const list = /IMAGE_EXTENSIONS: ReadonlySet<string> = new Set\(\[([^\]]+)\]/.exec(scan)![1]!;
    const taken = [...list.matchAll(/'\.(\w+)'/g)].map(([, name]) => name);
    expect(taken.length).toBeGreaterThan(5);
    expect([...IMAGE_EXTENSIONS].sort()).toEqual(taken.sort());
  });

  it('shows a path without hidden characters, and both ends of a long one', () => {
    expect(shownPath(`/a/${String.fromCharCode(0x202e)}gpj.exe`)).toBe('/a/gpj.exe');
    const long = shownPath(`/start/${'x'.repeat(400)}/end`);
    expect(long).toHaveLength(200);
    expect(long.startsWith('/start/')).toBe(true);
    expect(long.endsWith('/end')).toBe(true);
  });
});
