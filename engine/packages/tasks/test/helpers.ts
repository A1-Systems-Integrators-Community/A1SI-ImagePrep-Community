// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { toDbDate, type Db } from '@imageprep/db';
import { composePipeline, type Options } from '@imageprep/pixels';
import type { PipelineModule } from '../src/index.js';

/** A real photo-like image: gradients with a little structure, so the scorer and the encoders have something to do. */
export async function photo(
  width = 96,
  height = 64,
  format: 'png' | 'jpeg' = 'jpeg',
): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[i] = (x * 255) / width + ((x * y) % 7);
      raw[i + 1] = (y * 255) / height + ((x + y) % 5);
      raw[i + 2] = 128 + ((x ^ y) % 31);
    }
  }
  const image = sharp(raw, { raw: { width, height, channels: 3 } });
  return format === 'png' ? image.png().toBuffer() : image.jpeg({ quality: 90 }).toBuffer();
}

export const hex = (): string => randomUUID().replaceAll('-', '');
export const dashed = (h: string): string =>
  `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;

export async function insertOrg(db: Db, id: number): Promise<void> {
  await db
    .insertInto('accounts_organization')
    .values({
      id,
      name: `Org ${id}`,
      slug: `org-${id}`,
      is_active: 1,
      created_at: toDbDate(new Date()),
    })
    .execute();
}

/** An image row; returns its 32-hex id. */
export async function insertImage(
  db: Db,
  fields: { org: number; key?: string; deleted?: boolean } = { org: 1 },
): Promise<string> {
  const id = hex();
  await db
    .insertInto('images_image')
    .values({
      id,
      file: fields.key ?? `${fields.org}/${id}/photo.jpg`,
      filename: 'photo.jpg',
      content_type: 'image/jpeg',
      file_size: 1,
      content_hash: '',
      width: 96,
      height: 64,
      ai_detection_score: null,
      ai_detection_engine: '',
      ai_score_updated_at: null,
      ai_score_details: '[]',
      exif_data: '{}',
      notes: '',
      is_deleted: fields.deleted ? 1 : 0,
      deleted_at: null,
      created_at: toDbDate(new Date()),
      folder_id: null,
      organization_id: fields.org,
      uploaded_by_id: null,
    })
    .execute();
  return id;
}

export async function insertBatch(db: Db, org: number, imageIds: string[]): Promise<string> {
  const id = hex();
  await db
    .insertInto('batches_batch')
    .values({
      id,
      name: 'b',
      description: '',
      image_count: imageIds.length,
      created_at: toDbDate(new Date()),
      updated_at: toDbDate(new Date()),
      created_by_id: null,
      organization_id: org,
    })
    .execute();
  for (const [order, imageId] of imageIds.entries()) {
    await db
      .insertInto('batches_batchimage')
      .values({ order, added_at: toDbDate(new Date()), batch_id: id, image_id: imageId })
      .execute();
  }
  return id;
}

/** A `process` payload with the steps a host with these modules would send, unless it names others. */
export function withSteps(payload: unknown, modules: readonly Pick<PipelineModule, 'plan'>[] = []) {
  const options = (payload as { options?: Options } | null)?.options;
  if (!options) return payload;
  const plans = modules.flatMap((module) => (module.plan ? [module.plan] : []));
  const steps = composePipeline(options, plans).map((step) => step.name);
  return { steps, ...(payload as object) };
}
