// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it, vi } from 'vitest';
import { profileAction, profilesPage } from '../../src/profiles-page';
import type { ProfileList } from '../../src/profiles';
import { maySwitch } from '../../src/switch-profile';

const id = 'p-0123456789abcdef';
const list = (over: Partial<ProfileList> = {}): ProfileList => ({
  damaged: false,
  profiles: [
    { id: 'main', name: 'Main', missing: false },
    { id, name: 'Anna', missing: false },
  ],
  ...over,
});

describe('what the picker’s page asks for', () => {
  it.each([
    ['imageprep-profile:open?id=main', { kind: 'open', id: 'main' }],
    [`imageprep-profile:delete?id=${id}`, { kind: 'delete', id }],
    ['imageprep-profile:create?name=A+%26+B', { kind: 'create', name: 'A & B' }],
    [`imageprep-profile:rename?id=${id}&name=Bo`, { kind: 'rename', id, name: 'Bo' }],
    ['imageprep-profile:open?id=../../etc', null],
    ['imageprep-profile:open', null],
    ['imageprep-profile:rename?name=x', null],
    ['imageprep-profile:quit', null],
    [`imageprep-profile:create?name=${'x'.repeat(5000)}`, null],
    ['https://example.com/open?id=main', null],
    ['imageprep-terms:continue', null],
  ])('%s', (url, action) => {
    expect(profileAction(url)).toEqual(action);
  });
});

describe('the picker’s page', () => {
  it('has no script, no way out, and forms that go to main alone', () => {
    const page = profilesPage(list());
    expect(page).toContain(
      `content="default-src 'none'; style-src 'unsafe-inline'; form-action imageprep-profile:"`,
    );
    expect(page).not.toMatch(/<script|https?:|\son\w+=/i);
    const targets = [...page.matchAll(/(?:href|action)="([^"]*)"/g)].map((match) => match[1]);
    expect(targets.length).toBeGreaterThan(4);
    expect(targets.every((target) => target?.startsWith('imageprep-profile:'))).toBe(true);
  });

  it('says what a profile’s password does not do', () => {
    expect(profilesPage(list())).toContain('it does not encrypt your files');
  });

  it('shows names as text', () => {
    const name = `<img src=x onerror="a">'&`;
    const page = profilesPage(list({ profiles: [{ id, name, missing: false }] }));
    expect(page).not.toContain('<img');
    expect(page).toContain('&lt;img src=x onerror=&quot;a&quot;&gt;&#39;&amp;');
  });

  it('offers to delete any but the first, and to open none that is missing', () => {
    const page = profilesPage(
      list({
        profiles: [
          { id: 'main', name: 'Main', missing: false },
          { id, name: 'Anna', missing: true },
        ],
      }),
    );
    expect(page).not.toContain('delete?id=main');
    expect(page).toContain(`delete?id=${id}`);
    expect(page).not.toContain(`open?id=${id}`);
    expect(page).toContain('Its folder is missing');
  });

  it('says what went wrong, and changes nothing on a list it can’t read', () => {
    expect(profilesPage(list(), 'name_taken')).toContain('of that name already');
    expect(profilesPage(list())).not.toContain('role="alert"');
    const damaged = profilesPage(list({ damaged: true }));
    expect(damaged).toContain('Nothing was deleted');
    expect(damaged).not.toContain('<form');
    expect(damaged).not.toContain('delete?');
  });
});

describe('leaving a profile', () => {
  const dialogs = () => ({
    busy: vi.fn().mockResolvedValue(undefined),
    leaveJobs: vi.fn().mockResolvedValue(true),
  });

  it('needs no question when nothing runs', async () => {
    const ask = dialogs();
    await expect(maySwitch({ working: () => false, queued: async () => false }, ask)).resolves.toBe(
      true,
    );
    expect(ask.busy).not.toHaveBeenCalled();
    expect(ask.leaveJobs).not.toHaveBeenCalled();
  });

  it('is refused during an import or the like', async () => {
    const ask = dialogs();
    await expect(maySwitch({ working: () => true, queued: async () => true }, ask)).resolves.toBe(
      false,
    );
    expect(ask.busy).toHaveBeenCalledOnce();
    expect(ask.leaveJobs).not.toHaveBeenCalled();
  });

  it.each([true, null])('asks about queued jobs (%s), and looks again after', async (queued) => {
    const ask = dialogs();
    const idle = { working: () => false, queued: async () => queued };
    await expect(maySwitch(idle, ask)).resolves.toBe(true);
    ask.leaveJobs.mockResolvedValueOnce(false);
    await expect(maySwitch(idle, ask)).resolves.toBe(false);
    let working = false;
    ask.leaveJobs.mockImplementationOnce(async () => (working = true));
    await expect(
      maySwitch({ working: () => working, queued: async () => true }, ask),
    ).resolves.toBe(false);
    expect(ask.busy).toHaveBeenCalledOnce();
  });
});
