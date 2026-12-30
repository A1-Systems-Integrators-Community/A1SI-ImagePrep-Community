// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Vitest global setup: every test process starts with the engine's fontconfig, as the procs spawner starts a
// `pipeline` worker. A test worker is a child of this process, so the variable is in the environment it starts with,
// which is the only one fontconfig reads on Windows (`packages/pixels/src/fontconfig.ts`). Without it a watermark
// drawn in a test on Windows is refused.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fontconfigXml } from '../packages/pixels/src/fontconfig.js';

export default function setup(): () => void {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-test-fc-'));
  const file = path.join(dir, 'fonts.conf');
  writeFileSync(file, fontconfigXml(dir), { flag: 'wx', mode: 0o600 });
  process.env['FONTCONFIG_FILE'] = file;
  process.env['PANGOCAIRO_BACKEND'] = 'fc';
  // As in a worker (`procs/src/host.ts`): some tests load ONNX Runtime in their own process.
  process.env['ORT_DISABLE_TELEMETRY'] = '1';
  delete process.env['FONTCONFIG_PATH'];
  delete process.env['FONTCONFIG_SYSROOT'];
  return () => rmSync(dir, { recursive: true, force: true });
}
