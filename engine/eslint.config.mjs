// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';
import { presentModules, workspacePackages } from './tools/modules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCOPE = '@imageprep/';

// One block per package: it may import `@imageprep/x` only for the x its package.json declares (dependencies or
// devDependencies), and only through the package's index (no deep imports). tools/check-graph.mjs ties those
// declarations to graph.json (the design) and checks the relative paths.
const packages = workspacePackages(here);
const roots = [...new Set(packages.map((p) => p.from))].join('|');
const perPackage = packages.map(({ name, from, dir }) => {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const declared = Object.keys({
    ...pkg.dependencies,
    ...pkg.devDependencies,
  }).filter((n) => n.startsWith(SCOPE));
  return {
    files: [`${from}/${name}/**/*.ts`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [`${SCOPE}*`, ...declared.map((n) => `!${n}`)],
              message: `${pkg.name} does not declare this package: add it to package.json only if engine/graph.json (the design) allows it.`,
            },
            {
              group: [`${SCOPE}*/*`, `!${SCOPE}procs/hostile`],
              message: 'Import a package only through its index: no deep imports.',
            },
            {
              regex: `(^|/)(${roots})/`,
              message: 'Import a sibling package by its @imageprep name, not by path.',
            },
          ],
        },
      ],
    },
  };
});

// What a module's manifest says a tool wrote (`"imageprep": { "generated": ["<folder>"] }`)
const generated = presentModules(here).flatMap((m) =>
  (m.generated ?? []).map((folder) => `${m.from}/${m.name}/${folder}/**`),
);

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      // written by tools/modules.mjs
      'packages/sidecar/src/modules.*.generated.ts',
      ...generated,
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended, prettierConfig],
    files: ['**/*.ts'],
    languageOptions: { ecmaVersion: 2023, globals: globals.node },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    extends: [js.configs.recommended, prettierConfig],
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 2023, globals: globals.node },
  },
  ...perPackage,
);
