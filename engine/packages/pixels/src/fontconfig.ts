// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The fontconfig configuration the watermark is rendered under, and how a process tells whether it has it. No sharp
// here: the procs spawner's caller and the test setup write the file without loading libvips.
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The fontconfig configuration the text is rendered under: no font folders (only the font handed over by path is
 * known), a private cache folder, and fixed rendering (gray anti-aliasing, no hinting, no sub-pixel order), so the
 * machine's `/etc/fonts`, its installed fonts and its cache cannot change a pixel.
 */
export function fontconfigXml(cacheDir: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const set = (name: string, value: string) =>
    `<edit name="${name}" mode="assign" binding="strong">${value}</edit>`;
  const rendering = [
    set('antialias', '<bool>true</bool>'),
    set('hinting', '<bool>false</bool>'),
    set('hintstyle', '<const>hintnone</const>'),
    set('autohint', '<bool>false</bool>'),
    set('rgba', '<const>none</const>'),
    set('lcdfilter', '<const>lcdnone</const>'),
    set('embeddedbitmap', '<bool>false</bool>'),
  ];
  // both targets: the request (pattern) and the chosen face (font), after any default substitution
  return [
    '<?xml version="1.0"?>',
    '<fontconfig>',
    `<cachedir>${esc(cacheDir)}</cachedir>`,
    '<match target="pattern">',
    ...rendering,
    '</match>',
    '<match target="font">',
    ...rendering,
    '</match>',
    '</fontconfig>',
    '',
  ].join('\n');
}

export const FONTCONFIG_VARIABLES = [
  'FONTCONFIG_FILE',
  'FONTCONFIG_PATH',
  'FONTCONFIG_SYSROOT',
] as const;

type Env = Readonly<Record<string, string | undefined>>;
type Read = (file: string) => string;

const readText: Read = (file) => readFileSync(file, 'utf8');

/**
 * True when the process was started with the engine's configuration: `FONTCONFIG_FILE` names a file whose text is
 * exactly `fontconfigXml(<its own folder>)`, and neither `FONTCONFIG_PATH` nor `FONTCONFIG_SYSROOT` is set. That is
 * what the procs spawner writes for a `pipeline` worker (`fontconfigXml` option): "the one path" is recognized by what
 * it says, so a configuration of any other content (system font folders, hinting, sub-pixel order) never passes.
 */
export function hasEngineFontconfig(env: Env, read: Read = readText): boolean {
  const file = env['FONTCONFIG_FILE'];
  if (!file || env['FONTCONFIG_PATH'] || env['FONTCONFIG_SYSROOT']) return false;
  try {
    return read(file) === fontconfigXml(path.dirname(file));
  } catch {
    return false;
  }
}

/**
 * Why this process cannot render text that is the same on every machine, or null.
 *
 * - Started with the engine's configuration (`hasEngineFontconfig`): null on every OS.
 * - Linux and macOS otherwise: null; `useOwnFontconfig` replaces the environment (`process.env` is the C environment).
 * - **Windows otherwise: refused.** fontconfig reads the C runtime's copy of the environment taken when the process
 *   started, which `process.env` does not change, so only the spawner can set it: a watermark is drawn only in a
 *   worker the procs spawner started with the engine's configuration (or a test process the Vitest setup started so).
 * - **Windows also needs an ASCII `FONTCONFIG_FILE` path:** fontconfig reads the variable through the C runtime's
 *   ANSI code page, so a character the code page lacks becomes `?` and fontconfig silently falls back to its built-in
 *   configuration (measured on the CI runner, CP1252: a folder named `latin-ü` rendered the engine's bytes, `cyrillic-ж`
 *   other bytes). Which characters survive depends on the machine's code page, so only ASCII is accepted.
 * - **Windows also needs `PANGOCAIRO_BACKEND` = `fc` or `fontconfig` at start, never unset:** with it unset Pango
 *   picks its own font map (CoreText, then win32, then fontconfig, by what the build has), which ignores the
 *   configuration and the bundled font.
 */
export function fontconfigRefusal(
  platform: NodeJS.Platform,
  env: Env,
  read: Read = readText,
): string | null {
  // Pango's font map must be fontconfig's (the procs spawner sets it; on Windows nothing later can)
  const backend = env['PANGOCAIRO_BACKEND'];
  if (platform === 'win32' && backend !== 'fc' && backend !== 'fontconfig')
    return backend
      ? `The watermark cannot be drawn in a process started with PANGOCAIRO_BACKEND=${backend} (Windows).`
      : 'The watermark is drawn only in a process started with PANGOCAIRO_BACKEND=fc (Windows).';
  // eslint-disable-next-line no-control-regex -- the ASCII range, on purpose
  if (platform === 'win32' && /[^\x00-\x7f]/.test(env['FONTCONFIG_FILE'] ?? ''))
    return 'The watermark cannot be drawn when the fontconfig path is not ASCII (Windows reads it in the ANSI code page).';
  if (hasEngineFontconfig(env, read) || platform !== 'win32') return null;
  const set = FONTCONFIG_VARIABLES.filter((name) => env[name]);
  return set.length
    ? `The watermark cannot be drawn in a process started with ${set.join(', ')} set (Windows).`
    : "The watermark is drawn only in a process started with the engine's fontconfig (Windows).";
}
