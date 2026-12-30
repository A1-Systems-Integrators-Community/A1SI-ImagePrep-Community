// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The picker's page and what its links and forms ask for: pure. A static page with no script, like the Terms: main
 * reads the address a click or a form asks for and cancels the navigation (`profiles-window.ts`). What comes back is as
 * untrusted as any other text; `profiles.ts` checks it against the list.
 */
import { APP_NAME } from './branding';
import { MAX_NAME, type ProfileList, type ProfileProblem } from './profiles';

export const PICKER_TITLE = `${APP_NAME} profiles`;

const SCHEME = 'imageprep-profile:';

export type ProfileAction =
  | { kind: 'open'; id: string }
  | { kind: 'create'; name: string }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'delete'; id: string };

const ID = /^(main|p-[0-9a-f]{16})$/;

export function profileAction(url: string): ProfileAction | null {
  if (!url.startsWith(SCHEME) || url.length > 4096) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const id = parsed.searchParams.get('id') ?? '';
  const name = parsed.searchParams.get('name') ?? '';
  switch (parsed.pathname) {
    case 'open':
    case 'delete':
      return ID.test(id) ? { kind: parsed.pathname, id } : null;
    case 'create':
      return { kind: 'create', name };
    case 'rename':
      return ID.test(id) ? { kind: 'rename', id, name } : null;
    default:
      return null;
  }
}

const PROBLEMS: Record<ProfileProblem, string> = {
  name_empty: 'Type a name first.',
  name_taken: 'There is a profile of that name already.',
  too_many: 'There are as many profiles as ImagePrep can keep. Delete one first.',
  damaged: 'The list of profiles can’t be read, so it can’t be changed.',
  unknown: 'That profile is not there any more.',
  in_use: 'That profile is still in use. Try again in a moment.',
  failed: 'That did not work. Nothing was changed that you had.',
  half_deleted: 'That was only half done. ImagePrep finishes deleting it the next time it starts.',
};

const escapeHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const DAMAGED =
  'The list of profiles can’t be read. Nothing was deleted: the first library opens below, and the others are still in the “profiles” folder of ImagePrep’s data.';

export function profilesPage(list: ProfileList, problem: ProfileProblem | null = null): string {
  const rows = list.profiles.map(({ id, name, missing }) => {
    const shown = escapeHtml(name);
    const open = missing
      ? `<span class="open gone">${shown}<small>Its folder is missing</small></span>`
      : `<a class="open" href="${SCHEME}open?id=${id}">${shown}<span aria-hidden="true">Open ›</span></a>`;
    if (list.damaged) return `<li>${open}</li>`;
    const change = id === 'main' ? 'Rename' : 'Rename or delete';
    const remove =
      id === 'main'
        ? ''
        : `<a class="delete" href="${SCHEME}delete?id=${id}" aria-label="Delete ${shown}">Delete…</a>`;
    return `<li>${open}<details><summary aria-label="${change} ${shown}">${change}</summary>
<form action="${SCHEME}rename"><input type="hidden" name="id" value="${id}">
<input name="name" aria-label="New name for ${shown}" value="${shown}" maxlength="${MAX_NAME}" required><button>Rename</button>${remove}</form></details></li>`;
  });
  const said = list.damaged ? DAMAGED : problem && PROBLEMS[problem];
  const create = list.damaged
    ? ''
    : `<h2>New profile</h2>
<form action="${SCHEME}create"><input name="name" aria-label="Name of the new profile" placeholder="Name" maxlength="${MAX_NAME}" required><button>Create and open</button></form>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action ${SCHEME}">
<title>${escapeHtml(PICKER_TITLE)}</title>
<style>
:root{color-scheme:light dark}
body{margin:0;padding:24px 28px;font:14px system-ui,sans-serif;color:CanvasText;background:Canvas;cursor:default}
h1{margin:0 0 4px;font-size:20px}h2{margin:24px 0 8px;font-size:15px}p{margin:0 0 16px}
[role=alert]{padding:10px 12px;border:1px solid;border-radius:6px}
ul{list-style:none;margin:0;padding:0}li{border:1px solid GrayText;border-radius:8px;margin-bottom:8px;overflow:hidden}
.open{display:block;padding:12px 14px;font-size:15px;font-weight:600;color:inherit;text-decoration:none;overflow-wrap:anywhere}
a.open{display:flex;justify-content:space-between;gap:12px}a.open span{flex:none;font-weight:400;color:LinkText}a.open:hover{background:ButtonFace}.gone{color:GrayText}small{display:block;font-weight:400}
summary{padding:0 14px 10px;color:LinkText}form{display:flex;gap:8px;align-items:center}details form{padding:0 14px 12px}
input:not([type=hidden]){flex:1;min-width:0}input,button{font:inherit;padding:6px 10px}.delete{color:inherit}
:focus-visible{outline:3px solid Highlight;outline-offset:-3px}
</style></head><body>
<h1>Choose a profile</h1>
<p>Each profile has its own library, settings and password. A password locks the window; it does not encrypt your files.</p>
${said ? `<p role="alert">${said}</p>` : ''}
<ul>${rows.join('\n')}</ul>
${create}
</body></html>`;
}
