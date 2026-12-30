// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The pure parts (the ZIP and route cases belong to the routes' tests) plus golden pairs over adversarial names
// (fixtures/download-names-golden.json).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ArchiveNames,
  asciiName,
  casefold,
  contentDisposition,
  fit,
  MAX_NAME_BYTES,
  imageName,
  imageStem,
  outputExtension,
  outputName,
  platformOutputName,
  safeName,
  splitExtension,
  zipName,
  type NamedImage,
} from '../src/download-names.js';

const here = import.meta.dirname;
const bytes = (s: string) => Buffer.byteLength(s);
const cp = (...codes: number[]) => String.fromCodePoint(...codes);

describe('safeName', () => {
  const cases: [string, string][] = [
    ['photo.jpg', 'photo.jpg'],
    ['Custom (inline)', 'Custom (inline)'],
    ['名前 été.jpg', '名前 été.jpg'],
    ['a/b\\c.png', 'a-b-c.png'],
    ['a:*?"<>|b.png', 'a-b.png'],
    ['tab\there\n.png', 'tab-here-.png'],
    ['  .hidden. ', 'hidden'],
    ['CON.jpg', '_CON.jpg'],
    ['lpt1', '_lpt1'],
    ['CONSOLE.jpg', 'CONSOLE.jpg'],
    ['CON .jpg', '_CON .jpg'],
    ['nul. .png', '_nul. .png'],
    ['COM¹.txt', '_COM¹.txt'],
    ['lpt³', '_lpt³'],
    ['conin$.log', '_conin$.log'],
    ['CONOUT$', '_CONOUT$'],
    [`photo${cp(0x202e)}gpj.exe`, 'photo-gpj.exe'],
    [`a${cp(0x200b)}b${cp(0x200f)}c${cp(0x2066)}d.png`, 'a-b-c-d.png'],
    ['c1\x85\x9fcontrol.png', 'c1-control.png'],
    [`a${cp(0x061c)}b${cp(0xfeff)}c${cp(0x2028)}d${cp(0x2029)}e.png`, 'a-b-c-d-e.png'],
  ];
  it.each(cases)('%j -> %j', (raw, expected) => {
    expect(safeName(raw, 'fallback')).toBe(expected);
  });

  it.each(['', '..', ' . ', null, undefined])('nothing usable (%j) is the fallback', (raw) => {
    expect(safeName(raw, 'image-1234abcd.png')).toBe('image-1234abcd.png');
  });
  it('has an empty default fallback', () => expect(safeName('..')).toBe(''));

  it.each(['x'.repeat(300), 'é'.repeat(200)])(
    'a long name fits and keeps its extension',
    (stem) => {
      const name = safeName(`${stem}.jpeg`);
      expect(bytes(name)).toBeLessThanOrEqual(192);
      expect(name.endsWith('.jpeg')).toBe(true);
      expect(name.startsWith(stem.slice(0, 50))).toBe(true);
    },
  );

  it.each(['x.' + 'y'.repeat(253), 'a.' + 'é'.repeat(253)])(
    'a dot early in a long name is no extension',
    (raw) => {
      const name = safeName(raw);
      const names = new ArchiveNames();
      names.claim(name);
      const repeat = names.claim(name);
      for (const result of [name, repeat]) {
        expect(bytes(result)).toBeLessThanOrEqual(200);
        expect(result.slice(0, 2)).toBe(raw.slice(0, 2));
      }
      expect(repeat.endsWith(' (2)')).toBe(true);
    },
  );

  it('names are NFC', () => {
    expect(safeName('café.jpg'.normalize('NFD'))).toBe('café.jpg'.normalize('NFC'));
  });

  it('the module source has no format characters (Trojan Source)', () => {
    for (const file of ['download-names.ts', 'unicode-tables.ts', 'file-urls.ts']) {
      const source = readFileSync(path.join(here, '../src', file), 'utf8');
      const bad = [...source].filter(
        (c) =>
          /\p{Cf}/u.test(c) ||
          c === String.fromCharCode(0x2028) ||
          c === String.fromCharCode(0x2029),
      );
      expect(bad.map((c) => c.codePointAt(0)!.toString(16))).toEqual([]);
    }
  });
});

describe('helpers', () => {
  it('fit never cuts inside a character and tolerates a negative budget', () => {
    expect(fit('aé', 2)).toBe('a');
    expect(fit('日本', 4)).toBe('日');
    expect(fit('abc', -5)).toBe('');
  });
  it('splitExtension', () => {
    expect(splitExtension('photo.jpg')).toEqual(['photo', '.jpg']);
    expect(splitExtension('noext')).toEqual(['noext', '']);
    expect(splitExtension('.hidden')).toEqual(['.hidden', '']);
    expect(splitExtension('a.' + 'b'.repeat(17))).toEqual(['a.' + 'b'.repeat(17), '']);
  });
  it('outputExtension', () => {
    expect(outputExtension({ format: 'WebP!' })).toBe('webp');
    expect(outputExtension({ format: '' })).toBe('jpeg');
    expect(outputExtension({ format: 'a'.repeat(20) })).toBe('a'.repeat(10));
  });
  it('imageName falls back to image-<id> with the stored extension, and imageStem drops the extension', () => {
    const image: NamedImage = {
      pk: '00000000-0000-0000-0000-000000000001',
      filename: '..',
      file: '1/a/b.png',
      content_type: 'image/png',
    };
    expect(imageName(image)).toBe('image-00000000.png');
    expect(imageStem(image)).toBe('image-00000000');
    expect(imageName({ pk: 'abcdefghij', filename: '..', file: '', content_type: '' })).toBe(
      'image-abcdefgh',
    );
  });
  it('imageName never offers a picture under an extension that does not fit its content', () => {
    const of = (filename: string, content_type: string, file = '1/a/stored') =>
      imageName({ pk: 'abcdefghij', filename, file, content_type });
    expect(of('holiday.jpg.hta', 'image/jpeg')).toBe('holiday.jpg.hta.jpg');
    expect(of('run.exe', 'image/png')).toBe('run.exe.png');
    expect(of('noext', 'image/webp')).toBe('noext.webp');
    expect(of('.hidden', 'image/avif')).toBe('hidden.avif');
    expect(of('a.png', 'image/jpeg')).toBe('a.png.jpg');
    for (const name of ['a.JPG', 'a.jpeg', 'a.jfif', 'a.jpe'])
      expect(of(name, 'image/jpeg')).toBe(name);
    expect(of('a.TIFF', 'image/tiff')).toBe('a.TIFF');
    // a type that is not the library's own (a module's): the ending is the stored file's
    expect(of('draft.SKT', 'image/x-sketch', '1/a/x.skt')).toBe('draft.SKT');
    expect(of('draft.tif', 'image/x-sketch', '1/a/x.skt')).toBe('draft.tif.skt');
    expect(of('draft', 'image/x-sketch', '1/a/x.SKT')).toBe('draft.skt');
    expect(of('clip.anything', 'application/x-unknown')).toBe('clip.anything');
    // and the added extension never pushes the name past its bytes
    const long = of(`${'x'.repeat(250)}.hta`, 'image/jpeg');
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(MAX_NAME_BYTES);
    expect(long.endsWith('.jpg')).toBe(true);
  });
  it('casefold folds the sharp s, the final sigma and ligatures', () => {
    expect(casefold('Straße')).toBe('strasse');
    expect(casefold('ς')).toBe('σ');
    expect(casefold('ﬁ')).toBe('fi');
  });
});

const image = (filename: string): NamedImage => ({
  pk: '00000000-0000-0000-0000-000000000001',
  filename,
  file: '1/a/b.png',
  content_type: '',
});
const named = (filename: string, label: string, width: number, height: number, format = 'webp') =>
  outputName(image(filename), { preset_label: label, width, height, format });

describe('outputName', () => {
  it('image, label and size', () =>
    expect(named('photo.jpg', 'Instagram Post', 1080, 1080)).toBe(
      'photo_Instagram Post_1080x1080.webp',
    ));
  it('no label is named by its size', () =>
    expect(named('photo.jpg', '', 640, 480)).toBe('photo_640x480.webp'));
  it('a label that names the size does not repeat it', () =>
    expect(named('photo.jpg', '400x400', 400, 400, 'jpeg')).toBe('photo_400x400.jpeg'));
  it('a label naming another size keeps the real one', () =>
    expect(named('photo.jpg', '1400x1400 cover', 400, 400)).toBe(
      'photo_1400x1400 cover_400x400.webp',
    ));
  it('no format is a jpeg and no size is left out', () =>
    expect(named('photo.jpg', 'Web', 0, 0, '')).toBe('photo_Web.jpeg'));
  it('an unusable filename falls back to the image id', () =>
    expect(named('..', 'Web', 640, 480)).toBe('image-00000000_Web_640x480.webp'));
  it('long parts still leave the size', () => {
    const name = named('p'.repeat(250) + '.jpg', 'L'.repeat(250), 640, 480);
    expect(bytes(name)).toBeLessThanOrEqual(192);
    expect(name.endsWith('_640x480.webp')).toBe(true);
  });
  it('a platform name keeps the same budget', () => {
    const name = platformOutputName(
      image('p'.repeat(300) + '.png'),
      { format: 'webp' },
      'instagram',
      'post',
    );
    expect(bytes(name)).toBeLessThanOrEqual(192);
    expect(name.endsWith('_instagram_post.webp')).toBe(true);
    expect(name.startsWith('ppp')).toBe(true);
  });
  it('a huge size still fits', () => {
    const name = named('é'.repeat(250), 'L'.repeat(250), 2_147_483_647, 2_147_483_647);
    expect(bytes(name)).toBeLessThanOrEqual(192);
    expect(name.endsWith('_2147483647x2147483647.webp')).toBe(true);
  });
});

describe('ArchiveNames', () => {
  it('each repeat gets the next number', () => {
    const names = new ArchiveNames();
    const claimed = [1, 2, 3].map(() => names.claim('photo_Web_640x480.webp'));
    expect(claimed).toEqual([
      'photo_Web_640x480.webp',
      'photo_Web_640x480 (2).webp',
      'photo_Web_640x480 (3).webp',
    ]);
  });
  it('names differing only in case are one name', () => {
    const names = new ArchiveNames();
    expect([names.claim('originals/Photo.JPG'), names.claim('originals/photo.jpg')]).toEqual([
      'originals/Photo.JPG',
      'originals/photo (2).jpg',
    ]);
  });
  it('a dot in the folder is not an extension', () => {
    const names = new ArchiveNames();
    names.claim('processed/photo.png/README');
    expect(names.claim('processed/photo.png/README')).toBe('processed/photo.png/README (2)');
  });
  it('the same name in another folder is free; a name with no folder works', () => {
    const names = new ArchiveNames();
    expect([names.claim('a/photo.png'), names.claim('b/photo.png')]).toEqual([
      'a/photo.png',
      'b/photo.png',
    ]);
    expect([names.claim('x.png'), names.claim('x.png')]).toEqual(['x.png', 'x (2).png']);
  });
  it('NFC and NFD spellings are one name', () => {
    const names = new ArchiveNames();
    names.claim('café.jpg'.normalize('NFC'));
    expect(names.claim('café.jpg'.normalize('NFD')).endsWith(' (2).jpg')).toBe(true);
  });
  it('a first claim past the limit is shortened, keeping the extension', () => {
    const claimed = new ArchiveNames().claim('instagram/' + 'x'.repeat(300) + '.png');
    expect(claimed.startsWith('instagram/xxx')).toBe(true);
    expect(claimed.endsWith('.png')).toBe(true);
    expect(bytes(claimed.slice('instagram/'.length))).toBeLessThanOrEqual(200);
  });
  it('a shortened claim claimed again gets a number that still fits', () => {
    const names = new ArchiveNames();
    const long = safeName('s'.repeat(300) + '.png');
    names.claim(long);
    const again = names.claim(long);
    expect(bytes(again)).toBeLessThanOrEqual(200);
    expect(again.endsWith(' (2).png')).toBe(true);
  });
  it('many repeats stay unique and fast', () => {
    const names = new ArchiveNames();
    const all = Array.from({ length: 3000 }, () => names.claim('image.jpg'));
    expect(new Set(all).size).toBe(3000);
    expect(all.at(-1)).toBe('image (3000).jpg');
  });
  it('skips a number a later claim has already taken', () => {
    const names = new ArchiveNames();
    names.claim('a.png');
    names.claim('a (2).png');
    expect(names.claim('a.png')).toBe('a (3).png');
  });
});

const CJK = '写真';
const CJK_PCT = '%E5%86%99%E7%9C%9F';
const ARABIC = cp(0x0635, 0x0648, 0x0631, 0x0629);
const HEBREW = cp(0x05ea, 0x05de, 0x05d5, 0x05e0, 0x05d4);
const CAMERA = cp(0x1f4f7);
const DOT_LEADER = cp(0x2024);
const HEADER =
  /^(attachment|inline); filename="([\x20\x21\x23-\x5b\x5d-\x7e]*)"(?:; filename\*=utf-8''([A-Za-z0-9%!#$&+.^_`|~-]*))?$/;

describe('contentDisposition', () => {
  const cases: [string, string][] = [
    [`${CJK}.jpg`, 'download.jpg'],
    [`${CJK}_variants.zip`, 'variants.zip'],
    ['été.png', 'ete.png'],
    ['Café crème (2).jpeg', 'Cafe creme (2).jpeg'],
    [`${CAMERA} shot.webp`, 'shot.webp'],
    [`${ARABIC}.png`, 'download.png'],
    [`${HEBREW} 2024.png`, '2024.png'],
  ];
  it.each(cases)('%j gets both filenames', (name, plain) => {
    for (const asAttachment of [true, false]) {
      const header = contentDisposition(name, { asAttachment });
      const m = HEADER.exec(header);
      expect(m, header).not.toBeNull();
      expect(m![1]).toBe(asAttachment ? 'attachment' : 'inline');
      expect(m![2]).toBe(plain);
      expect(decodeURIComponent(m![3]!)).toBe(name);
    }
  });
  it('the UTF-8 name is percent-encoded', () => {
    expect(contentDisposition(`${CJK}.jpg`, { asAttachment: true })).toBe(
      `attachment; filename="download.jpg"; filename*=utf-8''${CJK_PCT}.jpg`,
    );
  });
  it('an ASCII name is sent as before', () => {
    expect(contentDisposition('photo_Custom (inline)_640x480.webp', { asAttachment: false })).toBe(
      'inline; filename="photo_Custom (inline)_640x480.webp"',
    );
  });
  it.each([
    ['photo.png\n', 'attachment; filename="photo.png-"'],
    ['line\r\nbreak.png', 'attachment; filename="line-break.png"'],
    ['a/b\\c.png', 'attachment; filename="a-b-c.png"'],
    [`${CJK}/photo.png`, `attachment; filename="photo.png"; filename*=utf-8''${CJK_PCT}-photo.png`],
  ])('the name is made safe first: %j', (name, header) => {
    expect(contentDisposition(name, { asAttachment: true })).toBe(header);
  });
  it('an empty name is the fallback', () => {
    expect(contentDisposition('', { asAttachment: true })).toBe('attachment; filename="download"');
  });
});

describe('asciiName', () => {
  it.each([
    ['ÇON.jpg', '_CON.jpg'],
    ['fullwidthＡＢ.png', 'fullwidthAB.png'],
    [`${CJK}.${CJK}`, 'download'],
    ['x¹.png', 'x1.png'],
    ['a／b：c＂d.png', 'a_b_c_d.png'],
    ['e' + cp(0x301) + 'te' + cp(0x301) + '.png', 'ete.png'],
  ])('%j -> %j', (name, expected) => expect(asciiName(name)).toBe(expected));
  it('a lookalike dot gives the ASCII name no extension', () => {
    const name = `photo.jpg${DOT_LEADER}hta`;
    expect(asciiName(name)).toBe('photo.jpg_hta');
    expect(contentDisposition(name, { asAttachment: true })).toBe(
      `attachment; filename="photo.jpg_hta"; filename*=utf-8''photo.jpg%E2%80%A4hta`,
    );
  });
});

describe('zipName', () => {
  it.each([
    ['CON', '', '_CON.zip'],
    ['..', '', 'download.zip'],
    ['.x', '_outputs', 'x_outputs.zip'],
    ['My Export', '_outputs', 'My_Export_outputs.zip'],
  ])('%j + %j -> %j', (base, suffix, expected) => {
    expect(zipName(base, suffix)).toBe(expected);
    expect(contentDisposition(zipName(base, suffix), { asAttachment: true })).toBe(
      `attachment; filename="${expected}"`,
    );
  });
  it('a long name fits', () => {
    const name = zipName(CJK.repeat(60), '_outputs');
    expect(bytes(name)).toBeLessThanOrEqual(192);
    expect(name.endsWith('_outputs.zip')).toBe(true);
  });
});

interface Golden {
  safeName: [string, string, string][];
  asciiName: [string, string][];
  contentDisposition: [string, string, string][];
  zipName: [string, string, string][];
  outputName: [string, string, number, number, string][];
  platformOutputName: [string, string][];
  archive: [string[], string[]][];
}
const golden: Golden = JSON.parse(
  readFileSync(path.join(here, 'fixtures/download-names-golden.json'), 'utf8'),
);

describe('the golden pairs', () => {
  it('safeName', () => {
    for (const [n, want, wantFb] of golden.safeName) {
      expect([n, safeName(n), safeName(n, 'FB')]).toEqual([n, want, wantFb]);
    }
  });
  it('asciiName', () => {
    for (const [n, want] of golden.asciiName) expect([n, asciiName(n)]).toEqual([n, want]);
  });
  it('contentDisposition', () => {
    for (const [n, att, inl] of golden.contentDisposition) {
      expect([
        n,
        contentDisposition(n, { asAttachment: true }),
        contentDisposition(n, { asAttachment: false }),
      ]).toEqual([n, att, inl]);
    }
  });
  it('zipName', () => {
    for (const [n, a, b] of golden.zipName)
      expect([n, zipName(n), zipName(n, '_x')]).toEqual([n, a, b]);
  });
  it('outputName', () => {
    for (const [n, label, w, h, want] of golden.outputName) {
      const img: NamedImage = {
        pk: '0b6fa1c2-0000-0000-0000-000000000000',
        filename: n,
        file: '1/x/up.PNG',
        content_type: '',
      };
      expect([
        n,
        label,
        w,
        h,
        outputName(img, { preset_label: label, width: w, height: h, format: 'WebP!' }),
      ]).toEqual([n, label, w, h, want]);
    }
  });
  it('platformOutputName', () => {
    for (const [n, want] of golden.platformOutputName) {
      expect([
        n,
        platformOutputName(
          { pk: '0b6fa1c2', filename: n, file: '' },
          { format: '' },
          'instagram',
          'post',
        ),
      ]).toEqual([n, want]);
    }
  });
  it('ArchiveNames sequences', () => {
    for (const [seq, want] of golden.archive) {
      const names = new ArchiveNames();
      expect(seq.map((s) => names.claim(s))).toEqual(want);
    }
  });
});
