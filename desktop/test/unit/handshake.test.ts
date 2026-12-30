// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { sidecarEnv } from '../../src/sidecar/command';
import { handshakeLine, newToken, parseReady, parseStep } from '../../src/sidecar/protocol';
import { engineView } from '../../src/sidecar/state';

describe('tokens', () => {
  it('are 32 random bytes in base64url', () => {
    const a = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a, 'base64url')).toHaveLength(32);
    expect(newToken()).not.toBe(a);
  });
});

describe('handshake line', () => {
  const handshake = {
    launch_token: newToken(),
    main_token: newToken(),
    allowed_origin: 'app://imageprep',
    install_dir: '/app/shared',
  };

  it('is one JSON line with the fields', () => {
    const line = handshakeLine(handshake);
    expect(line.endsWith('\n')).toBe(true);
    expect(line.indexOf('\n')).toBe(line.length - 1);
    expect(JSON.parse(line)).toEqual(handshake);
  });

  it('is refused over 4 KiB', () => {
    expect(() => handshakeLine({ ...handshake, allowed_origin: 'a'.repeat(4096) })).toThrow(
      '4 KiB',
    );
  });
});

describe('READY line', () => {
  const pipe = `\\\\.\\pipe\\imageprep-${'0a'.repeat(16)}`;

  it('names the socket, or the pipe on Windows', () => {
    expect(parseReady('READY {"socket": "/tmp/imageprep-x/engine"}', 'linux')).toBe(
      '/tmp/imageprep-x/engine',
    );
    expect(parseReady(`READY ${JSON.stringify({ socket: pipe, pid: 2 })}\r`, 'win32')).toBe(pipe);
  });

  it('ignores other output', () => {
    expect(parseReady('Starting')).toBeNull();
    expect(parseReady(' READY {"socket": "/a"}')).toBeNull();
    expect(parseReady('STARTING {"step": "opening"}')).toBeNull();
  });

  it.each([
    ['READY {"port": 51234}', 'linux'],
    ['READY {"socket": 5}', 'linux'],
    ['READY {"socket": "relative/engine"}', 'linux'],
    ['READY {"socket": "/a\\u0000b"}', 'linux'],
    [`READY ${JSON.stringify({ socket: pipe })}`, 'linux'],
    ['READY {"socket": "/tmp/engine"}', 'win32'],
    ['READY {"socket": "\\\\\\\\server\\\\pipe\\\\imageprep"}', 'win32'],
    ['READY {}', 'linux'],
    ['READY null', 'linux'],
    ['READY /tmp/engine', 'linux'],
  ] as const)('refuses %s on %s', (line, platform) => {
    expect(() => parseReady(line, platform)).toThrow('unusable READY');
  });
});

describe('STARTING line', () => {
  it('names a step this shell knows', () => {
    expect(parseStep('STARTING {"step":"checking"}')).toBe('checking');
    for (const other of ['STARTING {"step":"dancing"}', 'STARTING x', 'READY {}', 'STARTING null'])
      expect(parseStep(other)).toBeNull();
  });
});

describe('what the page is told of the engine', () => {
  it.each([
    [
      { status: 'starting', step: 'checking', again: false },
      { status: 'opening', step: 'checking' },
    ],
    [{ status: 'starting', step: 'opening', again: true }, { status: 'restarting' }],
    [{ status: 'ready', busy: false }, { status: 'ready' }],
    [{ status: 'ready', busy: true }, { status: 'busy' }],
    [{ status: 'failed', reason: '/secret/path', exitCode: 6 }, { status: 'stopped' }],
    [{ status: 'stopped' }, { status: 'stopped' }],
  ] as const)('%j is %j', (state, view) => {
    expect(engineView(state)).toEqual(view);
  });
});

describe('sidecar environment', () => {
  const shellEnv = {
    HOME: '/home/u',
    SystemRoot: 'D:\\Windows',
    PATH: '/usr/bin',
    Path: 'C:\\Users\\u\\bin',
    PYTHONPATH: '/tmp',
    LD_PRELOAD: 'x.so',
    DYLD_INSERT_LIBRARIES: 'x.dylib',
    NODE_OPTIONS: '--require x',
    HTTP_PROXY: 'http://proxy',
    UNLISTED: 'x',
    LANG: undefined,
  };

  it('passes on only the variables on the list', () => {
    expect(sidecarEnv(shellEnv, 'linux')).toEqual({ HOME: '/home/u', SystemRoot: 'D:\\Windows' });
  });

  it("gives Windows a PATH of system folders, so libuv does not copy the user's", () => {
    expect(sidecarEnv(shellEnv, 'win32')).toEqual({
      HOME: '/home/u',
      SystemRoot: 'D:\\Windows',
      PATH: 'D:\\Windows\\System32;D:\\Windows',
      NODE_PENDING_PIPE_INSTANCES: '64',
    });
    expect(sidecarEnv({}, 'win32').PATH).toBe('C:\\Windows\\System32;C:\\Windows');
  });
});
