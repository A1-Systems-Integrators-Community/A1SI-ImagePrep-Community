// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The watermark's fontconfig: the text renders the same bytes on Linux, macOS and Windows under the
// engine's configuration, which the procs spawner gives a `pipeline` worker at start; any other configuration is
// replaced (POSIX) or refused (Windows). And the overlay's size is measured before the real render.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_LIMITS,
  MAX_WATERMARK_CHARS,
  MEASURE_SIZE,
  overlayTooLarge,
  setLimits,
  countCodePoints,
  fontconfigRefusal,
  fontconfigXml,
  hasEngineFontconfig,
  makeRaster,
  predictedArea,
  textWatermark,
} from '../src/index.js';
import { limit } from '../../../test/machine.mjs';

/**
 * SHA-256 of `textWatermark(makeRaster(200, 80, 3), {text: 'Fonts: ag', center, opacity 1, 24 px})` under the
 * engine's fontconfig and Pango's fontconfig font map, the same on Linux, macOS and Windows. Windows matching it bit
 * for bit is the proof that it renders under the engine's configuration, not fontconfig's built-in fallback; macOS
 * matching it is the proof that the bundled DejaVu is drawn: with Pango's default CoreText map it drew Helvetica for
 * every family name, other bytes on every macOS version.
 */
const ENGINE_RENDER_SHA256 = 'a8f08b01eb8f296675df63b02026ba640338cf82ef3a337bc95593f28c5f79a8';

const here = fileURLToPath(new URL('.', import.meta.url));
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const SAMPLE = { text: 'Fonts: ag', position: 'center', opacity: 1, fontSize: 24 } as const;
const W = 200;
const H = 80;

/** The engine's render: the pinned bytes, on every OS. */
function expectEngineRender(rgb: Uint8Array): void {
  expect(rgb.length).toBe(W * H * 3);
  expect(sha(rgb)).toBe(ENGINE_RENDER_SHA256);
}

describe('which fontconfig a process renders under', () => {
  const engineFile = path.join('/x', 'fontconfig', 'fonts.conf');
  const files: Record<string, string> = {
    [engineFile]: fontconfigXml(path.dirname(engineFile)),
    '/etc/fonts/fonts.conf': '<fontconfig><dir>/usr/share/fonts</dir></fontconfig>',
    // the engine's text, but for another folder: a copy moved elsewhere is not the engine's
    '/moved/fonts.conf': fontconfigXml(path.dirname(engineFile)),
  };
  const read = (file: string) => {
    if (!(file in files)) throw new Error('ENOENT');
    return files[file] as string;
  };

  it('recognises the engine configuration by its text and folder, alone', () => {
    expect(hasEngineFontconfig({ FONTCONFIG_FILE: engineFile }, read)).toBe(true);
    expect(hasEngineFontconfig({ FONTCONFIG_FILE: '/etc/fonts/fonts.conf' }, read)).toBe(false);
    expect(hasEngineFontconfig({ FONTCONFIG_FILE: '/moved/fonts.conf' }, read)).toBe(false);
    expect(hasEngineFontconfig({ FONTCONFIG_FILE: '/missing.conf' }, read)).toBe(false);
    expect(hasEngineFontconfig({}, read)).toBe(false);
    for (const extra of ['FONTCONFIG_PATH', 'FONTCONFIG_SYSROOT'])
      expect(hasEngineFontconfig({ FONTCONFIG_FILE: engineFile, [extra]: '/etc' }, read)).toBe(
        false,
      );
  });

  it('accepts the engine configuration on every OS and refuses anything else on Windows', () => {
    const engine = { FONTCONFIG_FILE: engineFile, PANGOCAIRO_BACKEND: 'fc' };
    for (const platform of ['win32', 'linux', 'darwin'] as const)
      expect(fontconfigRefusal(platform, engine, read)).toBeNull();
    expect(
      fontconfigRefusal('win32', { ...engine, PANGOCAIRO_BACKEND: 'fontconfig' }, read),
    ).toBeNull();
    // unset is not fontconfig on Windows (Pango picks its own map)
    expect(fontconfigRefusal('win32', { FONTCONFIG_FILE: engineFile }, read)).toBe(
      'The watermark is drawn only in a process started with PANGOCAIRO_BACKEND=fc (Windows).',
    );
    expect(fontconfigRefusal('linux', { FONTCONFIG_FILE: engineFile }, read)).toBeNull();
    expect(
      fontconfigRefusal('linux', { FONTCONFIG_FILE: '/etc/fonts/fonts.conf' }, read),
    ).toBeNull();
    expect(fontconfigRefusal('linux', {}, read)).toBeNull();
    expect(fontconfigRefusal('win32', {}, read)).toBe(
      'The watermark is drawn only in a process started with PANGOCAIRO_BACKEND=fc (Windows).',
    );
    // a path fontconfig would read through the ANSI code page: refused on Windows only
    const cyrillic = path.join('/\u0436', 'fontconfig', 'fonts.conf');
    files[cyrillic] = fontconfigXml(path.dirname(cyrillic));
    expect(
      fontconfigRefusal('win32', { FONTCONFIG_FILE: cyrillic, PANGOCAIRO_BACKEND: 'fc' }, read),
    ).toBe(
      'The watermark cannot be drawn when the fontconfig path is not ASCII (Windows reads it in the ANSI code page).',
    );
    expect(fontconfigRefusal('linux', { FONTCONFIG_FILE: cyrillic }, read)).toBeNull();
    expect(fontconfigRefusal('win32', { PANGOCAIRO_BACKEND: 'fc' }, read)).toBe(
      "The watermark is drawn only in a process started with the engine's fontconfig (Windows).",
    );
    expect(
      fontconfigRefusal(
        'win32',
        { FONTCONFIG_FILE: engineFile, PANGOCAIRO_BACKEND: 'win32' },
        read,
      ),
    ).toBe(
      'The watermark cannot be drawn in a process started with PANGOCAIRO_BACKEND=win32 (Windows).',
    );
    expect(
      fontconfigRefusal('win32', { FONTCONFIG_FILE: engineFile, PANGOCAIRO_BACKEND: 'fc' }, read),
    ).toBeNull();
    expect(fontconfigRefusal('win32', { ...engine, FONTCONFIG_PATH: 'b' }, read)).toBe(
      'The watermark cannot be drawn in a process started with FONTCONFIG_FILE, FONTCONFIG_PATH set (Windows).',
    );
  });

  it("this test process was started with it (the Vitest setup), so it renders the engine's bytes in-process", async () => {
    expect(hasEngineFontconfig(process.env)).toBe(true);
    expect(process.env['PANGOCAIRO_BACKEND']).toBe('fc');
    const rgb = (await textWatermark(makeRaster(W, H, 3), SAMPLE)).data as Uint8Array;
    expectEngineRender(rgb);
  });
});

describe('the same bytes in a child process on every OS', () => {
  let work = '';
  let entry = '';
  beforeAll(() => {
    // inside the package, so the bundle's external `sharp` resolves
    work = mkdtempSync(path.join(here, '.font-'));
    const source = path.join(work, 'entry.ts');
    const src = path.join(here, '../src/index.ts').replace(/\\/g, '/');
    const font = path.join(here, '../assets/DejaVuSans.ttf').replace(/\\/g, '/');
    writeFileSync(
      source,
      `import { makeRaster, setFontPath, textWatermark } from '${src}';
setFontPath('${font}');
const out = await textWatermark(makeRaster(${W}, ${H}, 3), ${JSON.stringify(SAMPLE)});
process.stdout.write(Buffer.from(out.data as Uint8Array).toString('base64'));
`,
    );
    entry = path.join(work, 'entry.mjs');
    buildSync({
      entryPoints: [source],
      outfile: entry,
      bundle: true,
      platform: 'node',
      format: 'esm',
      external: ['sharp'],
      logLevel: 'silent',
    });
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  // Only what the child needs: no FONTCONFIG_* of this process (the Vitest setup's) leaks in. The raster comes back
  // as base64 on stdout.
  const run = (env: Record<string, string>): Uint8Array =>
    Buffer.from(
      execFileSync(process.execPath, [entry], {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '', ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
        // a sync child is out of reach of Vitest's own timeout
        timeout: limit(30_000),
        killSignal: 'SIGKILL',
      }).trim(),
      'base64',
    );

  /** What the procs spawner does for a `pipeline` worker (`host.ts`, `fontconfigXml` option). */
  const engineEnv = (name: string) => {
    const dir = path.join(work, name, 'fontconfig');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'fonts.conf');
    writeFileSync(file, fontconfigXml(dir));
    return { FONTCONFIG_FILE: file, PANGOCAIRO_BACKEND: 'fc' };
  };

  it("renders the engine's bytes under the engine's configuration, as a pipeline worker starts", async () => {
    const spawned = run(engineEnv('spawned'));
    expectEngineRender(spawned);
    // and exactly what this process renders: one machine, one result
    const own = (await textWatermark(makeRaster(W, H, 3), SAMPLE)).data as Uint8Array;
    expect(sha(spawned)).toBe(sha(own));
  });

  // On Windows fontconfig takes FONTCONFIG_FILE from the C runtime's narrow environment (the ANSI code
  // page). A data folder under a user name such as `Jürgen` or `Женя` puts non-ASCII in that path.
  // Measured on windows-latest (CP1252): `latin-ü` rendered the pinned bytes, `cyrillic-ж` fell back silently to
  // other bytes (147ff0dc...). So Windows refuses any non-ASCII path; Linux and macOS take it as it is.
  it('renders the same bytes under a non-ASCII worker folder on Linux and macOS, and refuses it on Windows', () => {
    expect(sha(run(engineEnv('ascii-root')))).toBe(ENGINE_RENDER_SHA256);
    for (const name of ['latin-\u00fc', 'cyrillic-\u0436']) {
      const env = engineEnv(name);
      if (process.platform === 'win32') {
        expect(() => run(env)).toThrow(/fontconfig path is not ASCII/);
      } else {
        expect(sha(run(env))).toBe(ENGINE_RENDER_SHA256);
      }
    }
  });

  it('replaces any other configuration on Linux and macOS, and refuses to draw on Windows', () => {
    const bare = path.join(work, 'bare.conf');
    writeFileSync(
      bare,
      `<?xml version="1.0"?><fontconfig><cachedir>${work}</cachedir></fontconfig>`,
    );
    // what a distribution's /etc/fonts can say: its own fonts, full hinting, sub-pixel colour, no anti-aliasing
    const hostile = path.join(work, 'hostile.conf');
    writeFileSync(
      hostile,
      '<?xml version="1.0"?><fontconfig><dir>/usr/share/fonts</dir><dir>/System/Library/Fonts</dir>' +
        '<dir>C:\\Windows\\Fonts</dir><cachedir>' +
        work +
        '</cachedir><match target="font">' +
        '<edit name="hintstyle" mode="assign"><const>hintfull</const></edit>' +
        '<edit name="rgba" mode="assign"><const>rgb</const></edit>' +
        '<edit name="antialias" mode="assign"><bool>false</bool></edit>' +
        '</match></fontconfig>',
    );
    // the engine's own text with a font folder added: not the engine's
    const tampered = engineEnv('tampered');
    writeFileSync(
      tampered.FONTCONFIG_FILE,
      fontconfigXml(path.dirname(tampered.FONTCONFIG_FILE)).replace(
        '<fontconfig>',
        '<fontconfig><dir>/usr/share/fonts</dir>',
      ),
    );
    const others: Record<string, string>[] = [
      {},
      { FONTCONFIG_FILE: bare, FONTCONFIG_PATH: work, XDG_DATA_HOME: work, HOME: work },
      { FONTCONFIG_FILE: hostile, HOME: work },
      tampered,
    ];
    for (const env of others) {
      if (process.platform === 'win32') {
        expect(() => run(env)).toThrow(/\(Windows\)/);
      } else {
        expect(sha(run(env))).toBe(sha(run(engineEnv('reference'))));
      }
    }
  });
});

describe('the overlay size', () => {
  it('counts code points without spreading the text, and stops one past the cap', () => {
    expect(countCodePoints('', 200)).toBe(0);
    expect(countCodePoints('a\u{1F600}b', 200)).toBe(3);
    expect(countCodePoints('\ud800x\udc00', 200)).toBe(3); // lone surrogates count one each
    expect(countCodePoints('x'.repeat(10_000_000), 200)).toBe(201);
    expect(countCodePoints('\u{1F600}'.repeat(MAX_WATERMARK_CHARS), 200)).toBe(200);
  });

  // Hex boxes for code points DejaVu lacks (four and six digits; the six-digit box is 1.37 em wide), combining marks
  // stacked on one base (36 em tall at 150 marks), and plain text.
  const texts = {
    bismillah: '\uFDFD'.repeat(12),
    tamil: '\u0BF5'.repeat(40),
    missing: '\u{12000}'.repeat(40),
    plane16: '\u{10FFFD}'.repeat(40),
    stacked: 'a' + '\u0301'.repeat(150),
    latin: 'Watermark Wg'.repeat(4),
  };

  it.each(Object.entries(texts))(
    'predicts no less than the real area from a small render (%s)',
    async (_name, text) => {
      const base = makeRaster(8, 8, 3);
      for (const size of [40, 97]) {
        const small = await overlaySize(text, MEASURE_SIZE);
        const real = await overlaySize(text, size);
        expect(predictedArea(small, size)).toBeGreaterThanOrEqual(real.width * real.height);
      }
      // and the step draws it (the overlay is clipped to the image)
      expect((await textWatermark(base, { text, fontSize: 40, opacity: 1 })).width).toBe(8);
    },
  );

  // The 16 px measure under-estimates a long run of narrow glyphs (advances rounded to whole pixels)
  it('refuses on the rendered overlay what the measure under-estimates', async () => {
    const text = 'l'.repeat(100) + 'a' + '\u0301'.repeat(99);
    expect(countCodePoints(text, 200)).toBe(200);
    const size = 20;
    const real = await overlaySize(text, size);
    const area = real.width * real.height;
    const predicted = predictedArea(await overlaySize(text, MEASURE_SIZE), size);
    expect(predicted).toBeLessThan(area);
    // a threshold between the two, above the one-em estimate: only the post-render check can refuse
    const threshold = Math.ceil((predicted + area) / 2);
    expect(200 * size * size * 1.25).toBeLessThan(threshold);
    try {
      setLimits({ maxPixels: Math.ceil(threshold / 2) });
      await expect(
        textWatermark(makeRaster(16, 16, 3), { text, fontSize: size, opacity: 1 }),
      ).rejects.toThrow('too large to draw');
      setLimits({ maxPixels: Math.ceil(area / 2) + 1 });
      expect((await textWatermark(makeRaster(16, 16, 3), { text, fontSize: size })).width).toBe(16);
    } finally {
      setLimits({ ...DEFAULT_LIMITS });
    }
  });

  it('refuses before the real render when the measured overlay is past the bomb threshold', async () => {
    // four six-digit hex boxes at 20 px: the one-em estimate says 2,000 px (at the limit), the text is about 2,100
    try {
      setLimits({ maxPixels: 1000 });
      expect(overlayTooLarge(4, 20)).toBe(false);
      await expect(
        textWatermark(makeRaster(16, 16, 3), { text: '\u{12000}'.repeat(4), fontSize: 20 }),
      ).rejects.toThrow('too large to draw (4 characters)');
    } finally {
      setLimits({ ...DEFAULT_LIMITS });
    }
  });

  it("turns cairo's refusal of a surface over 32,767 px into a step error", async () => {
    // 200 hex boxes at 333 px are about 91,000 px wide, yet under the 100 MP area threshold
    const text = '\u{12000}'.repeat(MAX_WATERMARK_CHARS);
    await expect(
      textWatermark(makeRaster(16, 16, 3), { text, fontSize: 333, opacity: 1 }),
    ).rejects.toThrow('The watermark text at 333 px is too large to draw.');
  });
});

/** The rendered text's size, as `renderText` makes it (libvips text with the bundled font, under the same config). */
async function overlaySize(text: string, size: number): Promise<{ width: number; height: number }> {
  const { default: sharp } = await import('sharp');
  const { fontPath } = await import('../src/index.js');
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const { info } = await sharp({
    text: { text: esc, font: `DejaVu Sans ${size}`, fontfile: fontPath(), rgba: true, dpi: 72 },
  })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height };
}
