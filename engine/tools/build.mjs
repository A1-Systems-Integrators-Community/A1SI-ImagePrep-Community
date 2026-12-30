// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Bundles the engine with esbuild into engine/dist/: one sidecar entry, plus one file per worker entry (each package's
// src/worker/*.ts -> dist/workers/<package>-<name>.mjs). The native modules stay external: they are installed per OS and
// arch and shipped as real files beside the bundle (`package-stage.mjs`).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { leanPackages } from './lean-packages.mjs';
import { workspacePackages, write as writeModules } from './modules.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTERNAL = ['sharp', 'onnxruntime-node', 'better-sqlite3'];

const entryPoints = {
  sidecar: path.join(root, 'packages/sidecar/src/main.ts'),
  // The same engine with the test launcher, for development only: `package-stage.mjs` leaves it out
  'sidecar-dev': path.join(root, 'packages/sidecar/src/dev/main.ts'),
};
writeModules(root);
const packages = workspacePackages(root);
for (const { name: pkg, dir: packageDir } of packages) {
  const dir = path.join(packageDir, 'src', 'worker');
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
    entryPoints[`workers/${pkg}-${path.basename(f, '.ts')}`] = path.join(dir, f);
  }
}

// The upload's parse worker holds only what it calls (`lean-packages.mjs`, which the tests that build it use too).
const UPLOAD_ENTRY = 'workers/tasks-upload';

// What `/health/` reports as `git_sha`: the commit, `-dirty` when a tracked file differs from it, `unknown` without
// git or a repository (the Windows mirror has none).
const described = spawnSync(
  'git',
  ['-C', root, 'describe', '--always', '--dirty', '--abbrev=40', '--exclude', '*'],
  { encoding: 'utf8' },
);
const commit = /^[0-9a-f]{40}(-dirty)?$/.exec((described.stdout ?? '').trim())?.[0] ?? 'unknown';

fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
const options = {
  define: { __BUILD_COMMIT__: JSON.stringify(commit) },
  outdir: path.join(root, 'dist'),
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: EXTERNAL,
  // ESM bundles of CommonJS dependencies still need require.
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  sourcemap: true,
  logLevel: 'warning',
  metafile: true,
};
const { [UPLOAD_ENTRY]: uploadEntry, ...others } = entryPoints;
const results = await Promise.all([
  build({ ...options, entryPoints: others }),
  build({
    ...options,
    entryPoints: { [UPLOAD_ENTRY]: uploadEntry },
    plugins: [leanPackages(root)],
  }),
]);
// The files a package reads beside the bundle once `import.meta.url` has moved: it names them in its manifest
// (`"imageprep": { "dist": [...] }`).
for (const { dir } of packages) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  for (const file of manifest.imageprep?.dist ?? []) {
    fs.copyFileSync(path.join(dir, file), path.join(root, 'dist', path.basename(file)));
  }
}
// The files the packages read by path (`new URL('../assets/...', import.meta.url)` points outside the bundle), kept
// beside the bundle in `dist/assets/` with their licence texts: the YuNet model (cv), the watermark font (pixels).
// The packaged engine reads them from here (`package-stage.mjs`).
const ASSETS = [
  ['cv', 'face_detection_yunet_2023mar.onnx'],
  ['cv', 'YUNET-LICENSE.txt'],
  ['pixels', 'DejaVuSans.ttf'],
  ['pixels', 'DejaVuSans-LICENSE.txt'],
];
fs.mkdirSync(path.join(root, 'dist', 'assets'), { recursive: true });
for (const [pkg, name] of ASSETS) {
  fs.copyFileSync(
    path.join(root, 'packages', pkg, 'assets', name),
    path.join(root, 'dist', 'assets', name),
  );
}
for (const [file, info] of results.flatMap((r) => Object.entries(r.metafile.outputs))) {
  if (!file.endsWith('.map')) console.log(`build: ${file} ${info.bytes} bytes`);
}
