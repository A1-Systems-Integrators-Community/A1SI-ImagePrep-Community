// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { afterEach, describe, it, expect, vi } from 'vitest';
import { setPageModule } from '@/modules';
import { friendlyCode, getShell, shellContext } from '../desktopShell';
import { useAuthStore } from '@/store/auth';
import { clearSessionToken, setSessionToken } from '../sessionToken';

afterEach(() => {
  delete window.imageprepShell;
  clearSessionToken();
  useAuthStore.setState({ orgId: null });
});

describe('getShell', () => {
  it('is null in a plain browser and for a lookalike', () => {
    expect(getShell()).toBeNull();
    window.imageprepShell = {} as never;
    expect(getShell()).toBeNull();
  });
  it('is the bridge when the preload exposed it', () => {
    const shell = {
      importImages: vi.fn(),
      importFolder: vi.fn(),
      exportLibrary: vi.fn(),
      importLibrary: vi.fn(),
      download: vi.fn(),
      restoreBackup: vi.fn(),
    };
    window.imageprepShell = shell;
    expect(getShell()).toBe(shell);
  });
});

describe('shellContext', () => {
  it('needs the session and the organization, and nothing else', () => {
    expect(shellContext()).toBeNull();
    setSessionToken('t'.repeat(40));
    expect(shellContext()).toBeNull();
    useAuthStore.setState({ orgId: 'org-1' });
    expect(shellContext()).toEqual({ sessionToken: 't'.repeat(40), organizationId: 'org-1' });
  });
});

describe('friendlyCode', () => {
  // Every code a file can be refused with: `engine/packages/library-api/src/{import-paths,ingest,safety,probe}.ts`.
  // Importing is the only way in, so a code without words is a refusal without a reason.
  it.each([
    ...['invalid_path', 'not_found', 'unreadable', 'symlink', 'directory', 'not_regular'],
    ...['inside_library', 'changed', 'insufficient_space', 'import_failed', 'invalid_filename'],
    ...['unsupported_type', 'file_too_large', 'dimension_too_large', 'too_many_pixels'],
    ...['invalid_dimensions', 'invalid_image', 'decompression_bomb', 'exif_too_large'],
    ...['parse_budget', 'parse_failed'],
    ...['schema_too_new', 'exists', 'engine_restarted', 'engine_stopped'],
  ])('has words for %s', (code) => {
    expect(friendlyCode(code)).not.toBe('It did not work.');
  });

  it('says that an unknown code did not work', () => {
    expect(friendlyCode('never_heard_of_it')).toBe('It did not work.');
  });

  it('has a module’s words for its own codes', () => {
    setPageModule({ messages: { its_own: 'The pencil is too hard.' } });
    expect(friendlyCode('its_own')).toBe('The pencil is too hard.');
    expect(friendlyCode('busy')).toMatch(/busy with something else/);
    setPageModule({});
  });
});

describe('shellContext', () => {
  it('sends the organization id as text: the API gives a number', () => {
    setSessionToken('s'.repeat(40));
    useAuthStore.setState({ orgId: 1 as unknown as string });
    expect(shellContext()).toEqual({ sessionToken: 's'.repeat(40), organizationId: '1' });
    useAuthStore.setState({ orgId: null });
    clearSessionToken();
  });
});
