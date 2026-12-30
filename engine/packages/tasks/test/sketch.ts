// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A made-up module, both halves: it takes in sketches (`.skt`, first bytes `SKT1`), which the worker has no decoder for, and
// has two steps, `stamp` (which records the picture's name, as the host half gave it) and `stamp_note` (four bytes more at the end
// of the output).
import {
  contractSpace,
  externalStep,
  makeRaster,
  registerStep,
  StepError,
  type PipelineContext,
  type PipelinePlan,
} from '@imageprep/pixels';
import type { DecodeRun, ImagePart, PipelineModule, SourceKind } from '../src/index.js';

export const SKETCH_MAX_BYTES = 20 * 1024 * 1024;
export const STAMP_BYTES_PER_PIXEL = 30;

/** A refusal the module wrote for the user. */
export class SketchRefusal extends Error {}

export interface SketchCalls {
  decodes: { file: string; run: DecodeRun }[];
}
export const sketchCalls = (): SketchCalls => ({ decodes: [] });
/** Each call's `quick`. */
export const looks = (calls: SketchCalls) => calls.decodes.map(({ run }) => run.quick);

/** What a file's name asks of the module: `refuse.skt`, `boom.skt`, `never.skt` (no quick look can be finished)... */
const asks = (file: string, what: string) => file.endsWith(`${what}.skt`);

export function sketchSource(calls: SketchCalls = sketchCalls()): SourceKind {
  const fail = (file: string, text: string) => {
    if (asks(file, 'refuse')) throw new SketchRefusal(text);
    if (asks(file, 'boom')) throw new Error('/Users/someone/secret/path exploded');
  };
  return {
    extensions: new Set(['.skt']),
    contentType: 'image/x-sketch',
    maxFileSize: SKETCH_MAX_BYTES,
    matches: (_name, head) => Buffer.from(head).subarray(0, 4).toString('latin1') === 'SKT1',
    mismatch: 'sketch_mismatch',
    notScored: 'A sketch has no score.',
    notShown: { code: 'sketch_original', detail: 'Download the sketch instead.' },
    isRefusal: (error) => error instanceof SketchRefusal,
    async decode(file, run) {
      calls.decodes.push({ file, run });
      fail(file, 'The sketch is refused: too many lines.');
      // the first quick look can never be finished, the second one can
      const done = !run.quick || (run.quick === 'again' && !asks(file, 'never'));
      return {
        data: new Uint8Array(40 * 30 * 3).fill(120),
        info: { width: 40, height: 30, done },
        size: [4000, 3000],
        exifData: asks(file, 'plain') ? null : { Make: 'Pencil' },
      };
    },
  };
}

export const stampPlan: PipelinePlan = {
  steps: (options) =>
    ['stamp', 'stamp_note']
      .filter((name) => Boolean(options[name]))
      .map((name) => ({ ...externalStep(name, 'stamps'), keepsAlpha: true })),
  bytesPerPixel: (options) => (options['stamp'] ? STAMP_BYTES_PER_PIXEL : 0),
};

/** The host's half. */
export const sketchPart = (calls?: SketchCalls): ImagePart => ({
  id: 'sketch',
  plan: stampPlan,
  source: sketchSource(calls),
  handOver(options, image) {
    if (options['stamp'] === 'refused') throw new StepError('This stamp is refused.');
    if (options['stamp'] === 'broken') throw new Error('/Users/someone/stamps is gone');
    return options['stamp'] ? { name: image.filename } : null;
  },
});

const named = new WeakMap<PipelineContext, string>();
export const NOTE = 'note';

/** The worker's half. */
export const sketchModule: PipelineModule = {
  id: 'sketch',
  plan: stampPlan,
  registerSteps() {
    registerStep('stamp', async (raster, ctx) => {
      ctx.stepParams = { name: named.get(ctx) };
      return { ...raster, data: (raster.data as Uint8Array).map((v) => v ^ 1) };
    });
    registerStep('stamp_note', async (raster, ctx) => {
      ctx.outputEdit = async () => (encoded) => Buffer.concat([encoded, Buffer.from(NOTE)]);
      return raster;
    });
  },
  prepare({ context, handed }) {
    const name = (handed as { name?: string } | null | undefined)?.name;
    if (name) named.set(context, name);
  },
  async finish({ data, info, space, limits }) {
    if (!info['done']) throw new Error('there is nothing to see yet');
    const [width, height] = [Number(info['width']), Number(info['height'])];
    return {
      raster: makeRaster(width, height, 3, contractSpace(space), data),
      row: { operation: 'sketch_decode', parameters: { info, limits } },
    };
  },
};
