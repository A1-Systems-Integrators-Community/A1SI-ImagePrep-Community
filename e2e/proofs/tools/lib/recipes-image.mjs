// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The image recipes: how each derived image is made from a pinned public source. Deterministic: the only randomness is
// a PRNG seeded by the recipe's id, so a rebuild on the same sharp gives the same pixels. manifest/derived.json names
// the recipe of each file.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

sharp.cache(false);
const OPEN = { failOn: 'none', limitInputPixels: false };

/** mulberry32 seeded from a string: the recipes' only source of randomness. */
export function prng(seed) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const gaussian = (rand) => {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
};

/** The source upright (EXIF orientation applied), sRGB, no alpha, at most `edge` px on the long side. */
export async function upright(file, edge) {
  let pipeline = sharp(file, OPEN).rotate().toColorspace('srgb').removeAlpha();
  if (edge) pipeline = pipeline.resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true, kernel: 'lanczos3' });
  return pipeline.png({ compressionLevel: 3 }).toBuffer();
}

const jpeg = (pipeline, options) => pipeline.jpeg({ mozjpeg: false, ...options });

async function centerCrop(buffer, ratio) {
  const { width, height } = await sharp(buffer).metadata();
  let w = width;
  let h = Math.round(width / ratio);
  if (h > height) {
    h = height;
    w = Math.round(height * ratio);
  }
  return sharp(buffer).extract({ left: Math.floor((width - w) / 2), top: Math.floor((height - h) / 2), width: w, height: h }).toBuffer();
}

// -- small lossless pictures --------------------------------------------------------------------------------------

/** The middle of the source in 3:2 or 2:3, at 768x512 or 512x768: 8-bit RGB without a profile, stored as PNG. */
async function lossless({ source, out }) {
  const base = await upright(source);
  const { width, height } = await sharp(base).metadata();
  const [w, h] = width >= height ? [768, 512] : [512, 768];
  if (width < w || height < h) throw new Error(`${width}x${height} is smaller than ${w}x${h}: it would be enlarged`);
  await sharp(base).resize(w, h, { fit: 'cover', kernel: 'lanczos3' }).png({ compressionLevel: 9 }).toFile(out);
}

// -- social media -----------------------------------------------------------------------------------------------

async function social({ source, out, params }) {
  const base = await upright(source);
  switch (params.style) {
    case 'ig': {
      const crop = await centerCrop(base, 4 / 5);
      await jpeg(sharp(crop).resize(1080, 1350, { fit: 'fill' }), { quality: 70, chromaSubsampling: '4:2:0' }).toFile(out);
      return;
    }
    case 'wa':
      await jpeg(sharp(base).resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }), { quality: 50, chromaSubsampling: '4:2:0' }).toFile(out);
      return;
    case 'gen3': {
      // Three generations of re-sharing: each resize and re-save adds blocking and loses detail.
      let buffer = base;
      for (const [edge, quality] of [[1200, 70], [1000, 60], [900, 55]]) {
        buffer = await jpeg(sharp(buffer).resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true }), { quality, chromaSubsampling: '4:2:0' }).toBuffer();
      }
      fs.writeFileSync(out, buffer);
      return;
    }
    case 'fb':
      await jpeg(sharp(base).resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }), { quality: 72, progressive: true, chromaSubsampling: '4:2:0' }).toFile(out);
      return;
    case 'thumb':
      await jpeg(sharp(base).resize({ width: 320, height: 320, fit: 'inside' }), { quality: 65, chromaSubsampling: '4:2:0' }).toFile(out);
      return;
    case 'webp':
      await sharp(base).resize({ width: 1080, height: 1080, fit: 'inside', withoutEnlargement: true }).webp({ quality: 55 }).toFile(out);
      return;
    default:
      throw new Error(`unknown social style ${params.style}`);
  }
}

// -- phones: ICC, EXIF, GPS, orientation ---------------------------------------------------------------------

const PHONE_EXIF = (model, make, orientation) => ({
  IFD0: { Make: make, Model: model, Software: 'Library recipe', DateTime: '2024:05:17 09:41:07', Orientation: String(orientation), XResolution: '72/1', YResolution: '72/1' },
  IFD2: { DateTimeOriginal: '2024:05:17 09:41:07', LensModel: `${model} back camera`, FNumber: '178/100', ExposureTime: '1/120', ISOSpeedRatings: '64' },
  // The GPS block (IFD3): a made-up position, there so the proofs can show it is dropped.
  IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '37/1 46/1 2970/100', GPSLongitudeRef: 'W', GPSLongitude: '122/1 25/1 1000/100', GPSAltitude: '16/1' },
});

async function phone({ source, out, params }) {
  const base = await upright(source);
  switch (params.profile) {
    case 'iphone-p3': {
      const { width, height } = await sharp(base).metadata();
      const long = Math.max(width, height);
      const edge = Math.min(4032, long);
      await jpeg(sharp(base).resize({ width: edge, height: edge, fit: 'inside' }).withIccProfile('p3').withExif(PHONE_EXIF('iPhone 15 Pro', 'Apple', 1)), { quality: 90, chromaSubsampling: '4:2:0' }).toFile(out);
      return;
    }
    case 'pixel-srgb':
      await jpeg(sharp(base).resize({ width: 4080, height: 4080, fit: 'inside', withoutEnlargement: true }).withExif(PHONE_EXIF('Pixel 8 Pro', 'Google', 1)), { quality: 92, chromaSubsampling: '4:2:0' }).toFile(out);
      return;
    case 'portrait-o6': {
      // A portrait photo as a phone stores it: landscape pixels and Orientation 6 ("rotate 90 degrees clockwise to view").
      const portrait = await centerCrop(base, 3 / 4);
      const stored = await sharp(portrait).resize({ width: 3000, height: 3000, fit: 'inside', withoutEnlargement: true }).rotate(270).toBuffer();
      // withExif alone drops the Orientation tag; withMetadata writes it.
      await jpeg(sharp(stored).withIccProfile('p3').withExif(PHONE_EXIF('iPhone 15 Pro', 'Apple', 6)).withMetadata({ orientation: 6 }), { quality: 90, chromaSubsampling: '4:2:0' }).toFile(out);
      return;
    }
    case 'orient': {
      // The same pixels with each of the eight EXIF orientations (a viewer shows them transformed; the app must show
      // the upright result of each).
      const small = await sharp(base).resize({ width: 1200, height: 1200, fit: 'inside' }).toBuffer();
      await jpeg(sharp(small).withMetadata({ orientation: params.orientation }), { quality: 88, chromaSubsampling: '4:2:0' }).toFile(out);
      return;
    }
    default:
      throw new Error(`unknown phone profile ${params.profile}`);
  }
}

// -- formats ------------------------------------------------------------------------------------------------------

/** A radial alpha mask: opaque in the middle, transparent at the corners. */
async function radialAlpha(width, height) {
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="g" cx="50%" cy="50%" r="55%"><stop offset="0%" stop-color="#fff"/><stop offset="70%" stop-color="#fff"/><stop offset="100%" stop-color="#000"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`;
  return sharp(Buffer.from(svg)).grayscale().raw().toBuffer();
}

async function withAlpha(base) {
  const { width, height } = await sharp(base).metadata();
  const alpha = await radialAlpha(width, height);
  const rgb = await sharp(base).removeAlpha().raw().toBuffer();
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = rgb[i * 3];
    rgba[i * 4 + 1] = rgb[i * 3 + 1];
    rgba[i * 4 + 2] = rgb[i * 3 + 2];
    rgba[i * 4 + 3] = alpha[i];
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } });
}

async function format({ source, out, params }) {
  const base = await upright(source, params.edge ?? 2048);
  switch (params.variant) {
    case 'png-rgb':
      return sharp(base).png({ compressionLevel: 6 }).toFile(out);
    case 'png-rgba':
      return (await withAlpha(base)).png({ compressionLevel: 6 }).toFile(out);
    case 'png-gray':
      return sharp(base).toColorspace('b-w').png().toFile(out);
    case 'png-gray16':
      return sharp(base).grayscale().toColorspace('grey16').png().toFile(out);
    case 'png-rgb16':
      return sharp(base).toColorspace('rgb16').png().toFile(out);
    case 'png-palette':
      return (await withAlpha(base)).png({ palette: true, colors: 128, dither: 1 }).toFile(out);
    case 'png-interlaced':
      return sharp(base).png({ progressive: true }).toFile(out);
    case 'webp-q50':
      return sharp(base).webp({ quality: 50 }).toFile(out);
    case 'webp-lossless':
      return sharp(base).webp({ lossless: true }).toFile(out);
    case 'webp-alpha':
      return (await withAlpha(base)).webp({ quality: 80, alphaQuality: 90 }).toFile(out);
    case 'avif-q50':
      return sharp(base).avif({ quality: 50, effort: 2 }).toFile(out);
    case 'avif-q80':
      return sharp(base).avif({ quality: 80, effort: 2 }).toFile(out);
    case 'avif-lossless':
      return sharp(await sharp(base).resize({ width: 1024, height: 1024, fit: 'inside' }).toBuffer()).avif({ lossless: true, effort: 2 }).toFile(out);
    case 'avif-alpha':
      return (await withAlpha(base)).avif({ quality: 70, effort: 2 }).toFile(out);
    case 'tiff-lzw':
      return sharp(base).tiff({ compression: 'lzw' }).toFile(out);
    case 'tiff-deflate':
      return sharp(base).tiff({ compression: 'deflate', predictor: 'horizontal' }).toFile(out);
    case 'tiff-none-16bit':
      return sharp(await sharp(base).resize({ width: 1600, height: 1600, fit: 'inside' }).toBuffer()).toColorspace('rgb16').tiff({ compression: 'none' }).toFile(out);
    case 'tiff-cmyk':
      return sharp(base).withIccProfile('cmyk').toColorspace('cmyk').tiff({ compression: 'lzw' }).toFile(out);
    case 'tiff-gray':
      return sharp(base).toColorspace('b-w').tiff({ compression: 'lzw' }).toFile(out);
    case 'jpeg-progressive':
      return jpeg(sharp(base), { quality: 85, progressive: true }).toFile(out);
    case 'jpeg-444-q98':
      return jpeg(sharp(base), { quality: 98, chromaSubsampling: '4:4:4' }).toFile(out);
    case 'jpeg-gray':
      return jpeg(sharp(base).toColorspace('b-w'), { quality: 85 }).toFile(out);
    case 'jpeg-cmyk':
      return jpeg(sharp(base).withIccProfile('cmyk').toColorspace('cmyk'), { quality: 88 }).toFile(out);
    case 'jpeg-p3':
      return jpeg(sharp(base).withIccProfile('p3'), { quality: 90 }).toFile(out);
    case 'jpeg-q10':
      return jpeg(sharp(base).resize({ width: 1600, height: 1600, fit: 'inside' }), { quality: 10 }).toFile(out);
    case 'jpeg-q30-444':
      return jpeg(sharp(base).resize({ width: 1600, height: 1600, fit: 'inside' }), { quality: 30, chromaSubsampling: '4:4:4' }).toFile(out);
    case 'gif':
      return sharp(base).resize({ width: 800, height: 800, fit: 'inside' }).gif().toFile(out);
    case 'bmp':
      return bmp(await sharp(base).resize({ width: 800, height: 800, fit: 'inside' }).raw().toBuffer({ resolveWithObject: true }), out);
    default:
      throw new Error(`unknown format variant ${params.variant}`);
  }
}

/** A 24-bit BMP, written by hand (sharp cannot write one): the app must refuse it, so any valid BMP will do. */
function bmp({ data, info }, out) {
  const { width, height, channels } = info;
  const row = Math.ceil((width * 3) / 4) * 4;
  const body = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * channels;
      const d = (height - 1 - y) * row + x * 3;
      body[d] = data[s + 2];
      body[d + 1] = data[s + 1];
      body[d + 2] = data[s];
    }
  }
  const header = Buffer.alloc(54);
  header.write('BM', 0, 'latin1');
  header.writeUInt32LE(54 + body.length, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(width, 18);
  header.writeInt32LE(height, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(24, 28);
  header.writeUInt32LE(body.length, 34);
  header.writeInt32LE(2835, 38);
  header.writeInt32LE(2835, 42);
  fs.writeFileSync(out, Buffer.concat([header, body]));
}

// -- defects: a clean reference and a damaged copy, so a correction can be measured -------------------------------

async function raw(buffer) {
  const { data, info } = await sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
const fromRaw = ({ data, width, height }) => sharp(data, { raw: { width, height, channels: 3 } });

async function reference({ source, out }) {
  await sharp(await upright(source, 1600)).png({ compressionLevel: 6 }).toFile(out);
}

async function defect({ source, out, id, params }) {
  const base = await upright(source, 1600);
  switch (params.kind) {
    case 'noise': {
      const { data, width, height } = await raw(base);
      const rand = prng(id);
      const sigma = params.sigma ?? 18;
      for (let i = 0; i < data.length; i++) data[i] = Math.max(0, Math.min(255, Math.round(data[i] + gaussian(rand) * sigma)));
      return fromRaw({ data, width, height }).png().toFile(out);
    }
    case 'blur':
      return sharp(base).blur(params.sigma ?? 2.2).png().toFile(out);
    case 'dark':
      return sharp(base).linear(0.42, 0).png().toFile(out);
    case 'bright':
      return sharp(base).linear(1.45, 38).png().toFile(out);
    case 'faded':
      return sharp(base).modulate({ saturation: 0.55 }).linear([0.68, 0.6, 0.48], [62, 58, 56]).png().toFile(out);
    case 'hazy':
      return sharp(base).linear(0.62, 255 * 0.38).png().toFile(out);
    case 'cast':
      return sharp(base).linear([0.74, 0.95, 1.32], [0, 0, 0]).png().toFile(out);
    case 'border':
      return sharp(base).extend({ top: 60, bottom: 60, left: 60, right: 60, background: '#ffffff' }).png().toFile(out);
    case 'negative':
      return sharp(base).negate({ alpha: false }).png().toFile(out);
    case 'vignette': {
      const { width, height } = await sharp(base).metadata();
      const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="g" cx="50%" cy="50%" r="72%"><stop offset="45%" stop-color="#fff"/><stop offset="100%" stop-color="#555"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`;
      return sharp(base).composite([{ input: Buffer.from(svg), blend: 'multiply' }]).png().toFile(out);
    }
    case 'skew':
      return sharp(base).rotate(params.degrees ?? 3, { background: '#ffffff' }).png().toFile(out);
    default:
      throw new Error(`unknown defect ${params.kind}`);
  }
}

// -- a synthetic document page, clean and as a poor scan ------------------------------------------------------------

const PAGE_TEXT = [
  'ALICE\u2019S ADVENTURES IN WONDERLAND',
  'Lewis Carroll (1865, public domain)',
  '',
  'Alice was beginning to get very tired of sitting by her sister on the bank, and of',
  'having nothing to do: once or twice she had peeped into the book her sister was reading,',
  'but it had no pictures or conversations in it, "and what is the use of a book," thought',
  'Alice, "without pictures or conversations?"',
  '',
  'So she was considering in her own mind (as well as she could, for the hot day made her',
  'feel very sleepy and stupid), whether the pleasure of making a daisy-chain would be worth',
  'the trouble of getting up and picking the daisies, when suddenly a White Rabbit with pink',
  'eyes ran close by her.',
  '',
  'There was nothing so very remarkable in that; nor did Alice think it so very much out of',
  'the way to hear the Rabbit say to itself, "Oh dear! Oh dear! I shall be late!" (when she',
  'thought it over afterwards, it occurred to her that she ought to have wondered at this,',
  'but at the time it all seemed quite natural); but when the Rabbit actually took a watch',
  'out of its waistcoat-pocket, and looked at it, and then hurried on, Alice started to her',
  'feet, for it flashed across her mind that she had never before seen a rabbit with either a',
  'waistcoat-pocket, or a watch to take out of it, and burning with curiosity, she ran across',
  'the field after it, and fortunately was just in time to see it pop down a large rabbit-hole',
  'under the hedge.',
];

async function docPage(params, id) {
  const width = 1654;
  const height = 2339;
  const lines = PAGE_TEXT.map((line, i) => `<text x="150" y="${220 + i * 54}" font-family="DejaVu Serif, Georgia, serif" font-size="${i === 0 ? 40 : 30}" ${i === 0 ? 'font-weight="bold"' : ''} fill="#1a1a1a">${line.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`).join('');
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#ffffff"/>${lines}</svg>`;
  let page = sharp(Buffer.from(svg)).png();
  if (params.kind === 'clean') return page.toBuffer();
  if (params.kind === 'skew') return sharp(await page.toBuffer()).rotate(params.degrees ?? 2.5, { background: '#ffffff' }).png().toBuffer();
  if (params.kind === 'scan') {
    // A poor scan: yellowed paper, grain, a little blur, a slight tilt, saved as JPEG.
    const tilted = await sharp(await page.toBuffer()).rotate(1.4, { background: '#f1ead2' }).blur(0.9).modulate({ saturation: 0.8 }).linear([0.96, 0.92, 0.8], [8, 8, 6]).toBuffer();
    const { data, width: w, height: h } = await raw(tilted);
    const rand = prng(id);
    for (let i = 0; i < data.length; i++) data[i] = Math.max(0, Math.min(255, Math.round(data[i] + gaussian(rand) * 9)));
    return fromRaw({ data, width: w, height: h }).jpeg({ quality: 78 }).toBuffer();
  }
  throw new Error(`unknown doc kind ${params.kind}`);
}

// -- synthetic edge cases and files that must be refused --------------------------------------------------------

async function gradient(width, height, channels = 3) {
  // A smooth diagonal gradient with a fine texture: compresses well, and decodes to a full-size raster.
  const rand = prng(`${width}x${height}`);
  const data = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels;
      const t = (x / width + y / height) / 2;
      data[i] = Math.round(255 * t);
      data[i + 1] = Math.round(255 * (1 - t));
      data[i + 2] = Math.round(128 + 100 * Math.sin((x + y) / 90));
      if (channels === 4) data[i + 3] = 255;
      if ((x + y) % 7 === 0) data[i] ^= rand() < 0.5 ? 1 : 0;
    }
  }
  return sharp(data, { raw: { width, height, channels } });
}

async function edge({ out, params }) {
  const [w, h] = params.size;
  const image = await gradient(w, h);
  if (params.format === 'png') return image.png({ compressionLevel: 2 }).toFile(out);
  if (params.format === 'jpeg') return jpeg(image, { quality: 80 }).toFile(out);
  if (params.format === 'webp') return image.webp({ quality: 70 }).toFile(out);
  throw new Error(`unknown edge format ${params.format}`);
}

async function negative({ source, out, params, id }) {
  const bytes = source ? fs.readFileSync(source) : Buffer.alloc(0);
  switch (params.kind) {
    case 'zero-byte':
      return fs.writeFileSync(out, Buffer.alloc(0));
    case 'truncated-jpeg':
      return fs.writeFileSync(out, bytes.subarray(0, Math.floor(bytes.length * 0.55)));
    case 'corrupt-png': {
      const copy = Buffer.from(bytes);
      const rand = prng(id);
      for (let i = 0; i < 40; i++) copy[Math.floor(copy.length * 0.4) + Math.floor(rand() * 2000)] ^= 0xff;
      return fs.writeFileSync(out, copy);
    }
    case 'text-as-image':
      return fs.writeFileSync(out, 'This is not an image. It is a plain text file with an image extension.\n'.repeat(40));
    case 'png-as-jpg':
      return fs.writeFileSync(out, bytes);
    case 'jpeg-plus-zip': {
      // A JPEG with an archive appended: valid as an image, and a classic polyglot.
      const zip = Buffer.from('504b0304140000000000', 'hex');
      return fs.writeFileSync(out, Buffer.concat([bytes, zip, Buffer.alloc(200, 0x41)]));
    }
    case 'heic-stub': {
      // Not a decodable HEIC: the file's type is what is refused, so the box layout is all that matters here.
      const ftyp = Buffer.alloc(24);
      ftyp.writeUInt32BE(24, 0);
      ftyp.write('ftypheic', 4, 'latin1');
      ftyp.write('mif1heic', 16, 'latin1');
      return fs.writeFileSync(out, Buffer.concat([ftyp, Buffer.alloc(4096, 0x20)]));
    }
    default:
      throw new Error(`unknown negative ${params.kind}`);
  }
}

export const IMAGE_RECIPES = {
  lossless,
  social,
  phone,
  format,
  reference,
  defect,
  edge,
  negative,
  async doc({ out, params, id }) {
    fs.writeFileSync(out, await docPage(params, id));
  },
};

export async function runImageRecipe(entry, { source, out }) {
  const recipe = IMAGE_RECIPES[entry.op];
  if (!recipe) throw new Error(`no image recipe "${entry.op}" for ${entry.id}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // sharp decides the format from the extension: write beside under the same extension, then rename.
  const staged = path.join(path.dirname(out), `.staging-${path.basename(out)}`);
  await recipe({ source, out: staged, params: entry.params ?? {}, id: entry.id });
  fs.renameSync(staged, out);
}
