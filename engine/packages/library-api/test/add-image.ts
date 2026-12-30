// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// Bringing a picture into a test's library the way the app does: a file on the disk, imported by its path.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAIN_TOKEN, type TestApi } from './helpers.js';

export interface ImportFields {
  folder_id?: string;
  tag_ids?: number[];
}

/** Imports one file named `name`: the image's JSON with 200, or `{code}` with 400 for a refused file. */
export async function addImage(
  api: TestApi,
  name: string,
  data: Buffer,
  fields: ImportFields = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'imageprep-add-'));
  try {
    const file = path.join(folder, name);
    await writeFile(file, data);
    const { status, body } = await api.json<Record<string, any>>({
      method: 'POST',
      url: '/api/v1/images/import/',
      payload: { paths: [file], ...fields },
      headers: { 'x-imageprep-main-token': MAIN_TOKEN },
    });
    if (status !== 200) return { status, body };
    const [result] = body.results;
    if (result.status !== 'ok') return { status: 400, body: result };
    return api.json({ method: 'GET', url: `/api/v1/images/${result.id}/` });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
