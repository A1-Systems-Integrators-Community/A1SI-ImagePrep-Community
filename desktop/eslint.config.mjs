// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';
import { moduleFolder } from './tools/modules.mjs';

const folder = moduleFolder();

export default tseslint.config(
  {
    ignores: [
      'dist',
      'dist-smoke',
      'release',
      'coverage',
      'engine-stage',
      '.dev-app',
      'src/modules.generated.ts',
      'src/identity.generated.ts',
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended, prettierConfig],
    files: ['**/*.ts'],
    languageOptions: {
      ecmaVersion: 2023,
      globals: globals.node,
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  // Nothing else imports the module's folder: what it adds comes through the seam alone
  ...(folder === null
    ? []
    : [
        {
          files: ['src/**/*.ts', 'test/**/*.ts'],
          ignores: [`**/${folder}/**`],
          rules: {
            'no-restricted-imports': [
              'error',
              {
                patterns: [
                  { regex: `(^|/)${folder}(/|$)`, message: 'Add it to the seam: src/modules.ts' },
                ],
              },
            ],
          },
        },
      ]),
);
