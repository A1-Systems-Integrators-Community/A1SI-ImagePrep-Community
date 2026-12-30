// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The file proxy (`?sig=` links) and the downloads: the original, the variants ZIP, the batch ZIP and the platform
// bundle. Every name comes from download-names.ts.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from '@imageprep/contract';
import { StorageError, zipStream, type StreamEntry } from '@imageprep/storage';
import { notAuthenticated, notFound, requireOrg, requireSession } from '@imageprep/http';
import {
  ArchiveNames,
  OUTPUT_FORMAT_FALLBACK,
  contentDisposition,
  imageName,
  imageStem,
  outputName,
  platformOutputName,
  zipName,
} from '../download-names.js';
import { TTL } from '../file-urls.js';
import { liveBatchImages } from '../batch-members.js';
import { pathUuid, uuidOut, type LibraryContext } from '../format.js';
import { kindOf } from '../kinds.js';
import type { ImageRow, OutputRow } from '../serialize.js';

const FILE_CACHE_CONTROL = `private, max-age=${TTL}`;

export const PLATFORM_DIMENSIONS: Record<string, Record<string, [number, number]>> = {
  instagram: { post: [1080, 1080], story: [1080, 1920], landscape: [1080, 566] },
  facebook: { post: [1200, 630], cover: [820, 312] },
  twitter: { post: [1200, 675], header: [1500, 500] },
  linkedin: { post: [1200, 627], cover: [1584, 396] },
  youtube: { thumbnail: [1280, 720] },
  tiktok: { post: [1080, 1920] },
  pinterest: { pin: [1000, 1500] },
};

/** The responsive breakpoints: width only, so their heights follow the source (platform bundles leave them out). */
export const WIDTH_ONLY_NAMES: ReadonlySet<string> = new Set(
  [320, 640, 768, 1024, 1280, 1536, 1920].map((w) => `Responsive ${w}w`),
);

const unauthorized = (detail: string) =>
  new HttpError(401, null, detail, {}, { 'WWW-Authenticate': 'Bearer' });

/** The types an original is served as; any other value of the column is not one the library writes. */
const SHOWN_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/tiff',
]);

const named = (image: ImageRow) => ({
  pk: uuidOut(image.id),
  filename: image.filename,
  file: image.file,
  content_type: image.content_type,
});

export function registerFiles(app: FastifyInstance, ctx: LibraryContext): void {
  const { db, auth } = ctx.deps;
  const guards = [requireSession(ctx.deps), requireOrg(ctx.deps)];
  const orgOf = (request: FastifyRequest) => request.org!.id;

  const sendStored = async (
    reply: FastifyReply,
    key: string,
    headers: Record<string, string>,
  ): Promise<FastifyReply> => {
    let opened;
    try {
      opened = await ctx.files.openSized(key);
    } catch (error) {
      if (error instanceof StorageError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
        ctx.deps.log('A stored file could not be opened');
        throw notFound('File not found');
      }
      throw error;
    }
    return reply.headers({ ...headers, 'Content-Length': String(opened.size) }).send(opened.stream);
  };

  // ---- the proxy: a signed link, or the session ------------------------------------------------------------
  /** The image a file request may read. A deleted one only where the caller says so (its thumbnails, for the deleted list). */
  const proxyImage = async (
    request: FastifyRequest,
    rawId: string,
    { includeDeleted = false }: { includeDeleted?: boolean } = {},
  ): Promise<ImageRow> => {
    const id = pathUuid(rawId);
    if (id === null) throw notFound();
    const sig = (request.query as Record<string, string | undefined>).sig;
    const urlPath = (request.raw.url ?? '').split('?')[0]!;
    if (sig) {
      const userId = await ctx.signer.verify(sig, urlPath);
      const user =
        userId === null
          ? undefined
          : await db
              .selectFrom('auth_user')
              .select('id')
              .where('id', '=', userId)
              .where('is_active', '=', 1)
              .executeTakeFirst();
      if (!user) throw unauthorized('Invalid or expired file link');
      const image = await db
        .selectFrom('images_image')
        .selectAll()
        .where('id', '=', id)
        .where('is_deleted', 'in', includeDeleted ? [0, 1] : [0])
        .executeTakeFirst();
      const member = image
        ? await db
            .selectFrom('accounts_organizationmembership as m')
            .innerJoin('accounts_organization as o', 'o.id', 'm.organization_id')
            .select('m.id')
            .where('m.user_id', '=', user.id)
            .where('m.organization_id', '=', image.organization_id)
            .where('o.is_active', '=', 1)
            .executeTakeFirst()
        : undefined;
      if (!image || !member) throw notFound('Image not found');
      return image;
    }
    if (!request.headers.authorization) throw unauthorized('Authentication required');
    await requireSession(ctx.deps)(request);
    const principal =
      request.principal ??
      (() => {
        throw notAuthenticated();
      })();
    const header = request.headers['x-organization-id'];
    const given = Array.isArray(header) ? header[0] : header;
    let orgId: number | null;
    if (given) orgId = (await auth.resolveOrg(principal.userId, given))?.id ?? null;
    else {
      const first = await db
        .selectFrom('accounts_organizationmembership as m')
        .innerJoin('accounts_organization as o', 'o.id', 'm.organization_id')
        .select('o.id')
        .where('m.user_id', '=', principal.userId)
        .where('o.is_active', '=', 1)
        .orderBy('m.id')
        .executeTakeFirst();
      orgId = first?.id ?? null;
    }
    if (orgId === null) throw notFound('Not found');
    const image = await db
      .selectFrom('images_image')
      .selectAll()
      .where('id', '=', id)
      .where('organization_id', '=', orgId)
      .where('is_deleted', 'in', includeDeleted ? [0, 1] : [0])
      .executeTakeFirst();
    if (!image) throw notFound('Image not found');
    return image;
  };

  app.get<{ Params: { id: string } }>('/api/v1/images/:id/file/', async (request, reply) => {
    const image = await proxyImage(request, request.params.id);
    const kind = kindOf(ctx.kinds, image.file);
    if (kind) throw new HttpError(415, kind.notShown.code, kind.notShown.detail);
    return sendStored(reply, image.file, {
      'Content-Type': SHOWN_TYPES.has(image.content_type) ? image.content_type : 'image/png',
      'Content-Disposition': contentDisposition(imageName(named(image)), { asAttachment: false }),
      'Cache-Control': FILE_CACHE_CONTROL,
    });
  });

  app.get<{ Params: { id: string; outputId: string } }>(
    '/api/v1/images/:id/outputs/:outputId/file/',
    async (request, reply) => {
      const image = await proxyImage(request, request.params.id, { includeDeleted: true });
      const outputId = pathUuid(request.params.outputId);
      const output =
        outputId === null
          ? undefined
          : await db
              .selectFrom('images_outputimage')
              .selectAll()
              .where('id', '=', outputId)
              .where('source_id', '=', image.id)
              .executeTakeFirst();
      // Of a deleted picture only its thumbnails are shown.
      if (image.is_deleted && output?.kind !== 'thumbnail') throw notFound('Image not found');
      if (!output) throw notFound('Output not found');
      return sendStored(reply, output.file, {
        'Content-Type': `image/${output.format || OUTPUT_FORMAT_FALLBACK}`,
        'Content-Disposition': contentDisposition(outputName(named(image), output), {
          asAttachment: false,
        }),
        'Cache-Control': FILE_CACHE_CONTROL,
      });
    },
  );

  // ---- downloads -----------------------------------------------------------------------------------------
  const sendZip = (reply: FastifyReply, entries: StreamEntry[], filename: string): FastifyReply =>
    reply
      .headers({
        'Content-Type': 'application/zip',
        'Content-Disposition': contentDisposition(filename, { asAttachment: true }),
      })
      .send(
        zipStream(entries, {
          onSkip: () => ctx.deps.log('A file could not be added to a ZIP and was left out'),
        }),
      );

  const entryFor = (name: string, key: string, size: number): StreamEntry => ({
    name,
    size,
    method: 'deflate',
    open: async () => (await ctx.files.openSized(key)).stream,
  });

  app.get<{ Params: { id: string } }>(
    '/api/v1/images/:id/download/',
    { preHandler: guards },
    async (request, reply) => {
      const id = pathUuid(request.params.id);
      const image =
        id === null
          ? undefined
          : await db
              .selectFrom('images_image')
              .selectAll()
              .where('id', '=', id)
              .where('organization_id', '=', orgOf(request))
              .where('is_deleted', '=', 0)
              .executeTakeFirst();
      if (!image) throw new HttpError(404, null, 'Image not found.');
      if (!image.file) throw new HttpError(404, null, 'Image file is not available.');
      try {
        await ctx.files.stat(image.file);
        const opened = await ctx.files.openSized(image.file);
        return reply
          .headers({
            'Content-Type': image.content_type || 'application/octet-stream',
            'Content-Disposition': contentDisposition(imageName(named(image)), {
              asAttachment: true,
            }),
            'Content-Length': String(opened.size),
          })
          .send(opened.stream);
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(404, null, 'The file is not available.');
      }
    },
  );

  const variantsOf = (imageIds: string[]) =>
    db
      .selectFrom('images_outputimage')
      .selectAll()
      .where('source_id', 'in', imageIds)
      .where('kind', '=', 'variant')
      .orderBy('created_at')
      .orderBy('id')
      .execute();

  app.get<{ Params: { id: string } }>(
    '/api/v1/images/:id/download-variants/',
    { preHandler: guards },
    async (request, reply) => {
      const id = pathUuid(request.params.id);
      const image =
        id === null
          ? undefined
          : await db
              .selectFrom('images_image')
              .selectAll()
              .where('id', '=', id)
              .where('organization_id', '=', orgOf(request))
              .where('is_deleted', '=', 0)
              .executeTakeFirst();
      if (!image) throw new HttpError(404, null, 'Image not found.');
      const outputs = await variantsOf([image.id]);
      if (outputs.length === 0) throw new HttpError(404, null, 'No processed variants available.');
      const names = new ArchiveNames();
      const entries = outputs
        .filter((o) => o.file)
        .map((o) => entryFor(names.claim(outputName(named(image), o)), o.file, o.file_size));
      return sendZip(reply, entries, `${imageStem(named(image))}_variants.zip`);
    },
  );

  /** The batch's live images in order, each with its variants (oldest first). */
  const batchImages = async (batchId: string) => {
    const links = await liveBatchImages(db, batchId)
      .selectAll('i')
      .orderBy('bi.order')
      .orderBy('bi.added_at')
      .orderBy('bi.id')
      .execute();
    const outputs = links.length ? await variantsOf(links.map((l) => l.id)) : [];
    const by = new Map<string, OutputRow[]>();
    for (const o of outputs)
      (by.get(o.source_id) ?? by.set(o.source_id, []).get(o.source_id)!).push(o);
    return { links, variants: by };
  };

  const findBatch = async (request: FastifyRequest, raw: string) => {
    const id = pathUuid(raw);
    const batch =
      id === null
        ? undefined
        : await db
            .selectFrom('batches_batch')
            .selectAll()
            .where('id', '=', id)
            .where('organization_id', '=', orgOf(request))
            .executeTakeFirst();
    if (!batch) throw new HttpError(404, null, 'Batch not found.');
    return batch;
  };

  app.get<{ Params: { batchId: string } }>(
    '/api/v1/batches/:batchId/download/',
    { preHandler: guards },
    async (request, reply) => {
      const batch = await findBatch(request, request.params.batchId);
      const { links, variants } = await batchImages(batch.id);
      if (links.length === 0) throw new HttpError(400, null, 'Batch contains no images.');
      const names = new ArchiveNames();
      const entries: StreamEntry[] = [];
      for (const image of links) {
        if (!image.file) continue;
        const original = names.claim(`originals/${imageName(named(image))}`);
        entries.push(entryFor(original, image.file, image.file_size));
        const folder = `processed/${original.slice('originals/'.length)}`;
        for (const o of variants.get(image.id) ?? []) {
          if (!o.file) continue;
          entries.push(
            entryFor(names.claim(`${folder}/${outputName(named(image), o)}`), o.file, o.file_size),
          );
        }
      }
      return sendZip(reply, entries, zipName(batch.name));
    },
  );

  app.get<{ Params: { batchId: string; platform: string } }>(
    '/api/v1/batches/:batchId/download/:platform/',
    { preHandler: guards },
    async (request, reply) => {
      const platform = request.params.platform.toLowerCase();
      const dims = Object.hasOwn(PLATFORM_DIMENSIONS, platform)
        ? PLATFORM_DIMENSIONS[platform]
        : undefined;
      if (!dims) {
        const available = Object.keys(PLATFORM_DIMENSIONS).sort().join(', ');
        throw new HttpError(400, null, `Unknown platform '${platform}'. Available: ${available}`);
      }
      const batch = await findBatch(request, request.params.batchId);
      const { links, variants } = await batchImages(batch.id);
      if (links.length === 0) throw new HttpError(400, null, 'Batch contains no images.');
      const names = new ArchiveNames();
      const entries: StreamEntry[] = [];
      for (const image of links) {
        if (!image.file) continue;
        let matched = false;
        for (const [preset, [w, h]] of Object.entries(dims)) {
          for (const o of variants.get(image.id) ?? []) {
            if (o.width !== w || o.height !== h || !o.file) continue;
            if (WIDTH_ONLY_NAMES.has(o.preset_label)) continue;
            const file = platformOutputName(named(image), o, platform, preset);
            entries.push(entryFor(names.claim(`${platform}/${file}`), o.file, o.file_size));
            matched = true;
          }
        }
        if (!matched) {
          entries.push(
            entryFor(
              names.claim(`${platform}/${imageName(named(image))}`),
              image.file,
              image.file_size,
            ),
          );
        }
      }
      return sendZip(reply, entries, zipName(batch.name, `_${platform}`));
    },
  );
}
