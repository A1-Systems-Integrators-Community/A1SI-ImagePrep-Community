// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `node engine/tools/upscale-model.mjs [--out <dir>] [--checkpoint <file>]` (`make engine-model`): builds
// `<dir>/realesrgan-x4plus.onnx` (default: the repository's `models/`) from the pinned checkpoint, reusing
// `models/RealESRGAN_x4plus.pth` when it is the pinned file. A download that fails leaves no
// file and says the upscale will use Lanczos (exit 0); bytes that do not match a pin are an error (exit 1).
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { ModelError, ensureModel } from './model.js';

export async function main(
  argv: readonly string[],
  repoRoot: string,
  ensure: typeof ensureModel = ensureModel,
): Promise<number> {
  let out = path.join(repoRoot, 'models');
  let checkpointFile: string | undefined = path.join(repoRoot, 'models', 'RealESRGAN_x4plus.pth');
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if ((flag === '--out' || flag === '--checkpoint') && value) {
      if (flag === '--out') out = path.resolve(value);
      else checkpointFile = path.resolve(value);
      i++;
    } else {
      process.stderr.write('usage: upscale-model.mjs [--out <dir>] [--checkpoint <file>]\n');
      return 64;
    }
  }
  mkdirSync(out, { recursive: true });
  try {
    const { file, status } = await ensure(out, { checkpointFile });
    process.stdout.write(`${status === 'built' ? 'Built' : 'Present'}: ${file}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ModelError && error.code === 'download_failed') {
      process.stderr.write(`WARNING: ${error.message}; upscaling will use Lanczos\n`);
      return 0;
    }
    process.stderr.write(`ERROR: ${(error as Error).message}\n`);
    return 1;
  }
}

const root = process.env['IMAGEPREP_REPO_ROOT'];
if (root) process.exitCode = await main(process.argv.slice(2), root);
