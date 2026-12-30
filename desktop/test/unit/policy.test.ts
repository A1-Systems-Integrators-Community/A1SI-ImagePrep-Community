// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { DEV_NAVIGATION, DEV_REQUEST_ORIGINS } from '../../src/dev/dev-config';
import { offlineSwitches } from '../../src/policy/offline';
import {
  isNavigationAllowed,
  isPermissionGranted,
  isRequestAllowed,
} from '../../src/policy/navigation';
import { refusedSwitch } from '../../src/policy/switches';
import { originOf } from '../../src/policy/url';

const app = [{ origin: 'app://imageprep', pathPrefix: '/' }];

describe('originOf', () => {
  it('names the origin of web and app URLs, and nothing else', () => {
    expect(originOf('app://imageprep/images')).toBe('app://imageprep');
    expect(originOf('http://LOCALHOST:80/a')).toBe('http://localhost');
    expect(originOf('data:text/html,hi')).toBeNull();
    expect(originOf('/relative')).toBeNull();
  });
});

describe('navigation (desktop)', () => {
  it('stays on the app', () => {
    expect(isNavigationAllowed('app://imageprep/images', app)).toBe(true);
  });

  it.each([
    'app://other/',
    'https://example.com/',
    'http://localhost:8080/login',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,hi',
  ])('refuses %s', (url) => {
    expect(isNavigationAllowed(url, app)).toBe(false);
  });
});

describe('navigation (dev)', () => {
  it.each(['http://127.0.0.1:3005/images'])('allows %s', (url) => {
    expect(isNavigationAllowed(url, DEV_NAVIGATION)).toBe(true);
  });

  it.each([
    'http://localhost:8080/admin/',
    'http://localhost:8080/images',
    'http://localhost:8080/images/../admin/',
    'http://localhost:8003/admin/',
    'https://accounts.google.com/',
    'http://localhost:9000/files/image.jpg',
    'http://localhost:8080/login?client_id=a',
  ])('refuses %s', (url) => {
    expect(isNavigationAllowed(url, DEV_NAVIGATION)).toBe(false);
  });
});

describe('requests', () => {
  const rules = { origins: ['app://imageprep', 'http://127.0.0.1:5000'], devtools: false };

  it('allows the app, the backend and inline data', () => {
    expect(isRequestAllowed('app://imageprep/index.html', rules)).toBe(true);
    expect(isRequestAllowed('http://127.0.0.1:5000/health/', rules)).toBe(true);
    expect(isRequestAllowed('data:image/png;base64,AA==', rules)).toBe(true);
    expect(isRequestAllowed('blob:app://imageprep/1', rules)).toBe(true);
  });

  it('cancels everything else', () => {
    expect(isRequestAllowed('https://example.com/', rules)).toBe(false);
    expect(isRequestAllowed('http://127.0.0.1:5001/', rules)).toBe(false);
    expect(isRequestAllowed('file:///etc/passwd', rules)).toBe(false);
    expect(isRequestAllowed('nonsense', rules)).toBe(false);
    expect(isRequestAllowed('devtools://devtools/bundled/x', rules)).toBe(false);
    expect(isRequestAllowed('devtools://devtools/bundled/x', { ...rules, devtools: true })).toBe(
      true,
    );
  });

  it('keeps the dev window on this machine', () => {
    const dev = { origins: DEV_REQUEST_ORIGINS, devtools: false };
    expect(isRequestAllowed('ws://127.0.0.1:3005/?token=hmr', dev)).toBe(true);
    expect(isRequestAllowed('https://fonts.googleapis.com/css', dev)).toBe(false);
  });
});

describe('permissions', () => {
  it.each(['media', 'geolocation', 'notifications', 'clipboard-read', 'openExternal', 'usb'])(
    'refuses %s',
    (permission) => {
      expect(isPermissionGranted(permission)).toBe(false);
    },
  );
});

describe('switches a packaged app refuses', () => {
  it.each([
    'no-sandbox',
    'single-process',
    'disable-seccomp-filter-sandbox',
    'disable-gpu-sandbox',
    'remote-debugging-port',
    'remote-debugging-pipe',
    'disable-web-security',
    'js-flags',
    'renderer-cmd-prefix',
    'utility-cmd-prefix',
    'zygote-cmd-prefix',
    'gpu-launcher',
    'browser-subprocess-path',
    'log-net-log',
    'ssl-key-log-file',
    'ignore-certificate-errors',
    'ignore-certificate-errors-spki-list',
    'no-proxy-server',
    'proxy-pac-url',
    'proxy-auto-detect',
  ])('--%s', (name) => {
    expect(refusedSwitch((s) => s === name)).toBe(name);
  });

  it('starts without them', () => {
    expect(refusedSwitch(() => false)).toBeNull();
  });
});

describe('offlineSwitches', () => {
  it('sends every connection nowhere, loopback included, and resolves no name', () => {
    expect(offlineSwitches(false)).toEqual([
      ['proxy-server', 'socks5://0.0.0.0:0'],
      ['proxy-bypass-list', '<-loopback>'],
      ['host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
    ]);
  });

  it('leaves loopback reachable for the dev server only', () => {
    const names = offlineSwitches(true).map(([name]) => name);
    expect(names).toEqual(['proxy-server', 'host-resolver-rules']);
  });
});
