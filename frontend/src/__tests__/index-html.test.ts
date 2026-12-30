// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { identity } from '../../../desktop/tools/modules.mjs';

// The icon index.html names, in frontend/public/. A missing file shows nothing at build time: the window just drops it.

// A path, not `new URL(…, import.meta.url)`, which Vite rewrites to a served URL (http://localhost:3000/…).
const frontendFile = (path: string) => resolve(import.meta.dirname, '../..', path);

const head = new DOMParser().parseFromString(
  readFileSync(frontendFile('index.html'), 'utf8'),
  'text/html',
).head;

describe('index.html', () => {
  it('links one icon, an SVG that exists', () => {
    const hrefs = Array.from(head.querySelectorAll('link[rel~="icon"]'), (link) =>
      link.getAttribute('href'),
    );

    expect(hrefs).toEqual(['/favicon.svg']);
    expect(readFileSync(frontendFile('public/favicon.svg'), 'utf8')).toContain('<svg');
  });

  it('leaves the app’s name to the build, which knows it', () => {
    expect(head.querySelector('title')?.textContent).toBe('%APP_NAME%');
    expect(import.meta.env.APP_NAME).toBe(identity().name);
  });

  it('is dark in dark mode before the app has drawn', () => {
    expect(head.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe(
      'light dark',
    );
  });
});
