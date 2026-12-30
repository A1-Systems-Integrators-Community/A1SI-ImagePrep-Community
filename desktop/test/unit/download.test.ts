// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The streaming download against a real loopback server and a real file system.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { insideFolder, openDownload, suggestedName, writeFailure } from '../../src/bridge/download';
import { createBridge, MAX_DOWNLOADS, type Dialogs } from '../../src/bridge/handlers';
import { parseDownload } from '../../src/bridge/validate';
import { onSocket } from './socket';

const context = { sessionToken: 'a'.repeat(43), organizationId: '1' };
const frame = { url: 'app://imageprep/' };
const event = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };
const posix = process.platform !== 'win32';

const servers: Server[] = [];
const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(path.join(tmpdir(), 'imageprep-dl-'));
  folders.push(made);
  return made;
};
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
});

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

async function serve(handler: Handler) {
  const server = createServer(handler);
  servers.push(server);
  return { socketPath: await onSocket(server), launchToken: 'L', mainToken: 'M' };
}

const body = Buffer.alloc(3 * 1024 * 1024, 7);
const attachment = { 'Content-Disposition': 'attachment; filename="a.zip"' };
const whole: Handler = (_request, response) => response.writeHead(200, attachment).end(body);

async function bridge(handler: Handler, target: string | null, over: Partial<Dialogs> = {}) {
  const session = await serve(handler);
  const appFolder = folder();
  const data = path.join(appFolder, 'data');
  mkdirSync(data);
  const dialogs = { pickSaveTarget: vi.fn().mockResolvedValue(target), ...over } as Dialogs;
  const made = createBridge({
    allowedOrigins: ['app://imageprep'],
    windowId: () => 1,
    session: () => session,
    ready: async () => session,
    dialogs,
    dataDir: data,
    appFolder,
    restart: () => {},
  });
  return { ...made, dialogs, data, appFolder };
}

const image = { ...context, kind: 'image', id: 'abc' };

describe('parseDownload', () => {
  it.each([
    [{ kind: 'image', id: 'i-1' }, '/api/v1/images/i-1/download/'],
    [{ kind: 'variants', id: 'i-1' }, '/api/v1/images/i-1/download-variants/'],
    [{ kind: 'batch', id: 'b' }, '/api/v1/batches/b/download/'],
    [{ kind: 'platform', id: 'b', platform: 'twitter' }, '/api/v1/batches/b/download/twitter/'],
    [{ kind: 'job', id: 'j' }, '/api/v1/jobs/j/download/'],
  ])('builds the route of %j itself', (what, route) => {
    expect(parseDownload({ ...context, ...what })?.route).toBe(route);
  });

  it.each([
    { kind: 'image', id: '../../x' },
    { kind: 'image', id: 'a', path: '/etc/passwd' },
    { kind: 'image', id: 'a', platform: 'x' },
    { kind: 'image', id: 'a', query: '?sig=a' },
    { kind: 'platform', id: 'a' },
    { kind: 'platform', id: 'a', platform: '../x' },
    { kind: 'url', id: 'a' },
    { kind: 'sketch', id: 'a' },
    { kind: 'toString', id: 'a' },
    { kind: 'image' },
  ])('refuses %j', (what) => {
    expect(parseDownload({ ...context, ...what })).toBeNull();
  });

  it('builds a kind a module adds from exactly its fields, and the usual ones as ever', () => {
    const sketch = {
      fields: ['layer'],
      route: (id: string, { layer }: Readonly<Record<string, string>>) =>
        layer === 'top' ? `/api/v1/sketches/${id}/${layer}/` : null,
      name: 'sketch.png',
    };
    const parse = (what: object) => parseDownload({ ...context, ...what }, { sketch });
    expect(parse({ kind: 'sketch', id: 's-1', layer: 'top' })).toEqual({
      ...context,
      kind: 'sketch',
      route: '/api/v1/sketches/s-1/top/',
      name: 'sketch.png',
    });
    for (const bad of [
      { kind: 'sketch', id: 's-1' },
      { kind: 'sketch', id: 's-1', layer: 5 },
      { kind: 'sketch', id: 's-1', layer: '../x' },
      { kind: 'sketch', id: '../s', layer: 'top' },
      { kind: 'sketch', id: 's-1', layer: 'top', platform: 'x' },
      { kind: 'image', id: 'i', layer: 'top' },
      { kind: ['sketch'], id: 's-1', layer: 'top' },
    ]) {
      expect(parse(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(parse({ kind: 'image', id: 'i' })?.route).toBe('/api/v1/images/i/download/');
  });

  it('needs the session and the organization', () => {
    expect(parseDownload({ kind: 'image', id: 'a' })).toBeNull();
    expect(parseDownload('x')).toBeNull();
  });
});

describe('download', () => {
  it('sends the launch token and the session, never the main token, and writes what arrives, over an existing file', async () => {
    const out = folder();
    const target = path.join(out, 'a.zip');
    writeFileSync(target, 'old');
    let seen: IncomingMessage['headers'] = {};
    const { download, dialogs } = await bridge((request, response) => {
      seen = request.headers;
      whole(request, response);
    }, target);
    expect(await download(event, image)).toEqual({ kind: 'saved', bytes: body.length });
    expect(readFileSync(target).equals(body)).toBe(true);
    expect(readdirSync(out)).toEqual(['a.zip']);
    expect(dialogs.pickSaveTarget).toHaveBeenCalledWith('a.zip');
    expect(seen['x-imageprep-launch-token']).toBe('L');
    expect(seen).not.toHaveProperty('x-imageprep-main-token');
    expect(seen.authorization).toBe(`Bearer ${context.sessionToken}`);
    expect(seen['x-organization-id']).toBe('1');
  });

  it('waits for a slow dialog, then writes a chunked body whole', async () => {
    const target = path.join(folder(), 'a.zip');
    const { download } = await bridge(
      (_request, response) => {
        response.writeHead(200);
        response.write(body);
        response.end(body);
      },
      null,
      {
        pickSaveTarget: () => new Promise((resolve) => setTimeout(() => resolve(target), 300)),
      },
    );
    expect(await download(event, image)).toEqual({ kind: 'saved', bytes: body.length * 2 });
  });

  it('writes nothing for a cancelled dialog', async () => {
    const { download } = await bridge(whole, null);
    expect(await download(event, image)).toEqual({ kind: 'cancelled' });
  });

  it('returns the code of a refusal and opens no dialog', async () => {
    const { download, dialogs } = await bridge((_request, response) => {
      response.writeHead(404).end(JSON.stringify({ detail: 'secret text', code: 'not_found' }));
    }, null);
    expect(await download(event, image)).toEqual({ kind: 'error', code: 'not_found', status: 404 });
    expect(dialogs.pickSaveTarget).not.toHaveBeenCalled();
  });

  it.each([
    ['chunked', {}],
    ['with a length', { 'Content-Length': String(body.length * 2) }],
  ])('leaves nothing, and the old file, when a body %s is cut off', async (_name, headers) => {
    const out = folder();
    const target = path.join(out, 'a.zip');
    writeFileSync(target, 'old');
    const { download } = await bridge((_request, response) => {
      response.writeHead(200, headers);
      response.write(body, () => response.destroy());
    }, target);
    expect(await download(event, image)).toEqual({ kind: 'error', code: 'incomplete' });
    expect(readFileSync(target, 'utf8')).toBe('old');
    expect(readdirSync(out)).toEqual(['a.zip']);
  });

  it('refuses a target inside the data folder, a linked folder included', async () => {
    const made = await bridge(whole, null);
    mkdirSync(path.join(made.data, 'library'));
    const targets = [
      path.join(made.data, 'imageprep.sqlite3'),
      path.join(made.data, 'library', 'x'),
      // another profile's folder
      path.join(made.appFolder, 'x'),
    ];
    if (posix) {
      const link = path.join(folder(), 'link');
      symlinkSync(made.data, link);
      targets.push(path.join(link, 'x'));
    }
    for (const target of targets) {
      vi.mocked(made.dialogs.pickSaveTarget).mockResolvedValueOnce(target);
      expect(await made.download(event, image)).toEqual({ kind: 'error', code: 'inside_library' });
      expect(existsSync(target)).toBe(false);
    }
  });

  it('says it cannot write to a folder that is not there', async () => {
    const { download } = await bridge(whole, path.join(folder(), 'gone', 'a.zip'));
    expect(await download(event, image)).toEqual({ kind: 'error', code: 'unwritable' });
  });

  it('keeps one dialog at a time and a bounded number of streams, and aborts them all', async () => {
    const out = folder();
    let pick = 0;
    let release: (value: string) => void = () => {};
    const made = await bridge(
      // never ends: only an abort finishes these
      (_request, response) => response.writeHead(200).write('x'),
      null,
      { pickSaveTarget: () => new Promise((resolve) => (release = resolve)) },
    );
    const running: Promise<unknown>[] = [];
    for (let i = 0; i < MAX_DOWNLOADS; i += 1) {
      running.push(made.download(event, image));
      await vi.waitFor(() => expect(release.name).toBeDefined());
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await made.download(event, image)).toEqual({ kind: 'error', code: 'busy' });
      release(path.join(out, `f${(pick += 1)}`));
      await vi.waitFor(() => expect(readdirSync(out)).toHaveLength(i + 1));
    }
    expect(await made.download(event, image)).toEqual({ kind: 'error', code: 'busy' });
    await made.abortDownloads();
    expect(readdirSync(out)).toEqual([]);
    for (const result of await Promise.all(running)) {
      expect(result).toEqual({ kind: 'error', code: 'incomplete' });
    }
  });

  it('does not restore while a download asks or streams: the restart would cut it off', async () => {
    let release: (value: null) => void = () => {};
    const made = await bridge(whole, null, {
      pickSaveTarget: () => new Promise((resolve) => (release = resolve)),
    });
    const running = made.download(event, image);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await made.restoreBackup(event, context)).toEqual({ kind: 'error', code: 'busy' });
    release(null);
    await running;
  });

  it('refuses another sender, junk, and no sidecar', async () => {
    const { download, dialogs } = await bridge(whole, null);
    expect(await download({ ...event, senderFrame: null }, image)).toMatchObject({
      code: 'refused',
    });
    expect(await download(event, { ...image, id: '/' })).toMatchObject({
      code: 'invalid_arguments',
    });
    expect(dialogs.pickSaveTarget).not.toHaveBeenCalled();
    const down = createBridge({
      allowedOrigins: ['app://imageprep'],
      windowId: () => 1,
      session: () => null,
      ready: async () => null,
      dialogs,
      dataDir: '/data',
      appFolder: '/data',
      restart: () => {},
    });
    expect(await down.download(event, image)).toMatchObject({ code: 'engine_stopped' });
  });

  it('asks again when the answer is cut off, and says so when that goes on', async () => {
    let asked = 0;
    const once = await bridge((request, response) => {
      asked += 1;
      if (asked === 1) request.socket.destroy();
      else whole(request, response);
    }, null);
    expect(await once.download(event, image)).toEqual({ kind: 'cancelled' });
    expect(asked).toBe(2);
    const made = await bridge((request) => request.socket.destroy(), null);
    expect(await made.download(event, image)).toEqual({ kind: 'error', code: 'engine_restarted' });
    const signal = AbortSignal.abort();
    await expect(
      openDownload(
        { socketPath: '/no/engine', launchToken: 'L', mainToken: 'M' },
        context,
        '/',
        signal,
      ),
    ).rejects.toThrow();
  });
});

describe('suggestedName', () => {
  const of = (value: string | undefined, kind = 'batch') =>
    suggestedName({ 'content-disposition': value }, kind);

  it('reads the encoded name first, then the quoted one, else a name for the kind', () => {
    expect(of('attachment; filename="x"; filename*=utf-8\'\'%C3%A9.zip')).toBe('é.zip');
    expect(of('attachment; filename="a b.zip"')).toBe('a b.zip');
    expect(of(undefined)).toBe('batch.zip');
    expect(of("attachment; filename*=utf-8''%E0%A4%A", 'image')).toBe('image');
    expect(suggestedName({}, 'sketch', 'sketch.png')).toBe('sketch.png');
    expect(of('attachment; filename="..."', 'other')).toBe('download');
  });

  it('offers no folder, control, direction mark or leading dot, and bounds the length', () => {
    expect(of("attachment; filename*=utf-8''..%2F..%2F.bashrc")).not.toMatch(/[/\\]|^\./);
    expect(of("attachment; filename*=utf-8''a%E2%80%AEgpj%00.exe")).toBe('a_gpj_.exe');
    expect(of(`attachment; filename="${'n'.repeat(300)}.zip"`)).toHaveLength(200);
  });
});

describe('writeFailure and insideFolder', () => {
  it('turns a file system error into a code', () => {
    expect(writeFailure({ code: 'ENOSPC' })).toBe('insufficient_space');
    expect(writeFailure({ code: 'EACCES' })).toBe('unwritable');
    expect(writeFailure(new Error('x'))).toBe('incomplete');
  });
  it('is false beside the folder and for a folder that is not there', async () => {
    const data = folder();
    expect(await insideFolder(path.join(data, '..', 'x'), data)).toBe(false);
    expect(await insideFolder('/nowhere/x', data)).toBe(false);
  });
});
