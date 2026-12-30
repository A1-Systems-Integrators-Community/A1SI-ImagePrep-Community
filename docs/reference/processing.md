# Processing pipeline

How an image is processed: the order of the steps, what each option does and accepts, output, upscaling and the
AI-detection score. The engine decodes, resizes and encodes with sharp (libvips), has its own code for the other pixel
operations, and runs its two models (face detection and upscaling) on ONNX Runtime. How a job moves through the system is
in [`architecture.md`](architecture.md#a-processing-job). When this page and the code disagree, the code wins.

## A job, one image at a time

The task `processing.process_single_image` (`engine/packages/tasks/src/image-run.ts`) processes each image of a job.
The sidecar itself never decodes the file: the work happens in worker processes. An image of up to 5 megapixels has a
90 s soft and 120 s hard limit; a larger one gets 18 s a megapixel (900 s at 50 MP), and a job that upscales also gets
the model's time.

1. **Decode, within the limits.** A file may be at most 50 MB. Only JPEG, PNG, WebP, AVIF and TIFF
   are decoded, and the size in the header must be at most 10,000 px a side and 50 million pixels before a pixel is
   read. The job's planned size and memory are checked at the same point.
2. **Normalise the mode.** Steps work on 8 bits per channel, RGB or RGBA:

   | Source | Becomes | How |
   | ------ | ------- | --- |
   | RGB, RGBA | unchanged | 16-bit RGB is reduced to 8 bits and recorded (`source_bits: 16`) |
   | 16-bit grayscale | RGB | scaled by 8 bits, not clipped |
   | Grayscale or palette with transparency | RGBA | alpha kept |
   | CMYK | RGB | through the embedded ICC profile when there is one, else the standard formula |
   | RGB or RGBA with a non-sRGB ICC profile | the working space | converted through the embedded profile; colours outside sRGB are clipped in an sRGB job. A profile that can't be read or applied is ignored (`icc_ignored`) |
   | 32-bit float | refused | the image fails with a message |
   | anything else (grayscale, palette) | RGB | converted |

   A change is an `input_mode_convert` history row with the before and after (`icc_from`, `icc_to`).
3. **Turn it upright.** A phone stores a portrait as landscape pixels with an EXIF Orientation tag, and no output
   carries the source's EXIF, so every source is turned upright at decode, in every job. The history gets an
   `exif_orientation` row (`orientation_from` 2-8, and what was `applied`); a TIFF gets no row. The `auto_orient` option changes nothing in a job; the app doesn't offer it.
4. **Run the steps** the job's frozen options ask for (order below), each recorded as a history row with its duration
   and, where a step reports them, its parameters.
5. **Encode, store and record** the output (format, size, the quality actually used), with its AI-detection score.

A file past a limit, or one that isn't an image in those formats, fails that image and not the job; the thumbnail and
scoring tasks apply the same checks. The job's error list shows the text of a refusal the engine wrote; any other
failure shows a fixed message. Cancelling a job stops it at the next step and removes the half-done image's rows;
finished images stay.

## Step order

The order is fixed (`composePipeline` in `engine/packages/pixels/src/compose.ts`); options only switch steps on or off.
Step names are what the history shows.

| # | Steps | Options |
| - | ----- | ------- |
| 1 | `auto_orient`, `rotate_fixed`, `rotate_arbitrary`, `flip_horizontal`, `flip_vertical`, `deskew` | `auto_orient`; `rotation_fixed` (90/180/270); `rotation_angle`, `rotation_expand`, `rotation_fill_color`; flips; `deskew` |
| 2 | `crop` | `crop_mode` "aspect_ratio" with `crop_aspect_ratio` ("W:H"): the largest centred crop with that ratio |
| 3 | `resize`, then `upscale` | `target_width`, `target_height`, `resize_mode` (fit: within the box, up or down, and exactly the one side given when only one is; fit_down: the same but never enlarged; fill; exact; percent), `resampling` (lanczos, bicubic, bilinear, nearest); `upscale_scale` (2, 3, 4) |
| 4 | `circle_crop`, `border`, `aspect_ratio_pad` | `circle_crop`, `circle_crop_background`; `border_width`, `border_color`; `aspect_ratio_pad`, `aspect_ratio_pad_color` |
| 5 | `auto_levels`, `auto_contrast`, `auto_white_balance`, `brightness`, `contrast`, `exposure`, `gamma`, `shadows_highlights`, `tone_curve` | the matching fields; `tone_curve_preset` |
| 6 | `color_temperature`, `tint`, `vibrance`, `saturation`, `histogram_equalization` | the matching fields |
| 7 | `denoise_<method>`, `unsharp_mask`, `clarity`, `dehaze` | `denoise_method` (bilateral, nlm, gaussian, median, wavelet, tv), `denoise_strength`; `sharpen_*`; `clarity`; `dehaze`, `dehaze_strength` |
| 8 | `lens_ca_removal`, `lens_vignette_correction`, `lens_distortion_correction`, `purple_fringe_removal` | the matching fields and strengths |
| 9 | `despeckle`, `dust_scratch_removal`, `moire_removal`, `descreen`, `auto_trim`, `remove_color_cast`, `restore_faded`, `binarize`, `invert_negative` | the matching fields and strengths |
| 10 | `text_watermark` | `watermark_*` |
| 11 | `film_grain`, `red_eye_removal`, `deconvolution_sharpen`, `content_dewarp` | see "Options and their limits" |
| 12 | `set_dpi`, `quality_validation` | `dpi`; `quality_validation`, `quality_min_ssim` (0.65), `quality_min_psnr` (20 dB) |
| 13 | `format_conversion` | `output_format` (jpeg, png, webp, avif), `quality`, `optimize_file_size`, `optimize_target_bytes` |

**Alpha.** Every step keeps an alpha channel. Colour-only steps run on the RGB channels while the pipeline sets the
alpha aside and puts it back unchanged; steps that move pixels (orientation, crop, resize, upscale, canvas, trim, lens
distortion, dewarp) move the alpha with them; the text watermark draws over
it. JPEG output has no alpha.

**Format conversion is always last.** It is the only step that produces the file.

An option left unset is stored as `null` in the job's snapshot, and every step then uses its own default (dehaze
strength 50, film-grain intensity 25, deconvolution sigma 2.0).

## Options and their limits

The preset API (`/api/v1/presets/`) and inline jobs (`/api/v1/jobs/`) accept the same options and refuse the same
values with a 400, from one table (`engine/packages/jobs-api/src/options.ts`). The app's form refuses them before
anything is sent, with a message under the field.

| Option | Accepts | Notes |
| ------ | ------- | ----- |
| `crop_mode` | "none", "aspect_ratio" | "aspect_ratio" needs `crop_aspect_ratio`, two 1-4 digit positive numbers ("16:9") |
| `resize_mode` | fit, fit_down, fill, exact, percent | |
| `resampling` | lanczos, bicubic, bilinear, nearest | |
| `upscale_scale` | 2, 3, 4, or null | see "Upscaling" |
| `film_grain_intensity`, `film_grain_size`, `film_grain_color` | 0-100, 0.5-5.0, true/false | the grain is seeded from the image |
| `red_eye_removal` | true/false | eyes are found with the YuNet face model; at most 20 are corrected |
| `deconvolution_sigma`, `deconvolution_method` | 0.5-10, "wiener" or "rl" | Gaussian point-spread function; "rl" is Richardson-Lucy |
| `content_dewarp_strength` | 0-100 | flattens book-spine curvature; images under 100 px, or with no curve found, pass unchanged |
| `optimize_file_size`, `optimize_target_bytes` | true/false, 1,024-50,000,000 | the target is required when on |
| `circle_crop`, `circle_crop_background` | true/false, "#rrggbb" or blank | the centred square, transparent outside its circle (PNG, WebP, AVIF); JPEG fills the outside with the background, white when blank |
| `rotation_fill_color` | `[]` (black), or 3 (RGB) or 4 (RGBA) integers 0-255 | |
| `aspect_ratio_pad_color`, `border_color`, `watermark_color` | "#rrggbb" or blank (the default) | |
| `output_format` | jpeg, png, webp, avif | |
| `quality` | 1-100 | |
| `target_width`, `target_height` | 1-8192 | |
| `rotation_angle` | -360 to 360 degrees, or null | positive is counter-clockwise |
| `border_width` | 0-500 px, or null | |
| `dpi` | 1-4800, or null | metadata only; pixels aren't resampled |
| `color_profile` | blank, srgb, display_p3, adobe_rgb | adds no step: it sets the working colour space |

The steps that make the image larger (`resize`, including the scaled image before a `fill` crop, `upscale`, `border`,
`aspect_ratio_pad`, `rotate_arbitrary` with `rotation_expand`, and `deskew`) check their result against the size limits
before allocating it; past them the image fails with a message.

**Hidden** (stored on presets, accepted by neither API): background removal and replacement. `crop_mode` takes `none` and
`aspect_ratio`: no option asks for a crop around a face. A field that is no option is ignored.

## Platform size presets

`engine/packages/jobs-api/src/platform-presets.ts` lists every platform size (71): profile photos,
banners and web avatar sizes, posts, responsive web breakpoints, app icons (iOS, Android, web app), splash and launch
images, Open Graph and X card images, and blog covers (Medium, Hashnode, Substack, Dev.to). Each entry says where its
numbers come from. Apart from the breakpoints they are exact sizes: the image is scaled to cover the size and the centre
is cropped (`resize_mode` "fill"), after the source is turned upright.

- **The responsive web breakpoints are widths only,** for `srcset`: "Responsive 320w", 640w, 768w, 1024w, 1280w, 1536w
  and 1920w (WebP at quality 85). A wider source comes out exactly that wide, its height following its aspect ratio; a
  narrower one is never enlarged and keeps its own size (`fit_down` with no height). A `srcset` descriptor must
  therefore use the output's real width, which its download name shows (`photo_Responsive 1920w_900x600.webp`), and the
  history says the source was kept (`enlarged: false`, `kept`). The platform bundles leave their outputs out, even when
  one happens to have a platform's size.
- The X and Instagram profile photos are circle crops (PNG, transparent outside, the cut-away colour cleared).
- Where a platform caps the upload, the preset meets the cap: a JPEG gets the size target, a PNG is under it because of
  its dimensions.
- The YouTube banner is YouTube's minimum, 2048 x 1152; its notes give the safe area for text and logos.
- The sidecar writes each entry as a read-only system preset at every start. `GET /api/v1/platform-presets/` lists them
  with their `preset_id`; `GET /api/v1/presets/?category=app_icon` (or another category, or `all`) lists the presets
  themselves; a job takes any of them as `preset_id`.
- The app's Load Preset menu lists them with their sizes. Picking one loads its preset into the options form, and
  Process All sends the job by that `preset_id` while the options are unchanged; after an edit it sends the options as
  the form holds them.

## Output encoding

`format_conversion` encodes in this order of precedence:

1. **A size target**, when `optimize_file_size` is on and the format is JPEG, WebP or AVIF: a binary search for the
   highest quality, at most `quality` and at least 30, whose output fits `optimize_target_bytes`. If even 30 is too big,
   the quality-30 output is kept. The history row records the quality used, the target and whether it was met. PNG
   ignores the target.
2. **Plain encoding** at `quality`: JPEG with optimised Huffman tables and 4:2:0 chroma subsampling below quality 95
   (4:4:4 at 95 and above); WebP effort 4; AVIF 4:2:0; PNG at the highest compression (lossless). JPEG output drops
   alpha. A DPI is written into JPEG and PNG.

By default no output gets an ICC profile: the pixels are sRGB, which browsers and platforms assume for an untagged
image. Converting rather than carrying the source's profile is the safer choice for web output, since many platforms
strip profiles on upload. A job that asks for Display P3 or Adobe RGB gets that space's profile in every format. The
source's EXIF, GPS and XMP are never written to the output.

## Wide-gamut output (`color_profile`)

| `color_profile` | At decode | The steps work on | Output |
| --------------- | --------- | ----------------- | ------ |
| blank or `srgb` (the default) | a tagged source is converted to sRGB (colours outside it clipped); an untagged one is taken as sRGB | sRGB values | no ICC profile |
| `display_p3` | every source is converted to it, through its own profile or from sRGB; one already tagged Display P3 is left as it is | Display P3 values | the Display P3 profile, in every format |
| `adobe_rgb` | the same, to Adobe RGB (1998) | Adobe RGB values | the Adobe RGB (1998)-compatible profile |

- **The profiles** are ICC v2 matrix profiles the engine builds from the published primaries.
- **JPEG carries the profile too.** A platform that strips profiles on upload shows wide-gamut values as sRGB, dull and
  shifted; for those, sRGB stays the safer choice.
- **Precision:** the steps work in 8 bits, so a wider space has coarser steps.
- **Colours you give are sRGB** (`border_color`, `aspect_ratio_pad_color`, `watermark_color`, `rotation_fill_color`,
  the circle crop's background) and are converted into the working space, so #ff0000 is sRGB red in a Display P3 output
  too.
- **Steps that assume sRGB values** work on the values as they are: the colour adjustments act on the working space's
  values, so their effect differs slightly from an sRGB job's, and the upscale model was trained on sRGB images. The
  AI-detection score is measured on an sRGB copy of a wide-gamut image.
- **History:** `input_mode_convert` records `icc_from` and `icc_to`; the format row records `icc_profile`.

## Upscaling

`upscale_scale` runs after `resize` and before the canvas steps:

- **Limits first.** The output (width x scale, height x scale) must be within 10,000 px a side and 50 million pixels, or
  the image fails before any work.
- **Real-ESRGAN x4plus** on ONNX Runtime, in 128 px tiles with a 10 px overlap, for inputs up to 2 megapixels. It uses
  the platform's accelerator where one is available (CoreML on macOS, DirectML on Windows) and the CPU otherwise. A 2x
  or 3x request is the 4x result resized down with Lanczos; an alpha channel is resized separately and put back.
- **Lanczos** instead, with the reason in the history: the input is over 2 MP, the model file is missing, or the model
  failed. A cancel, a time limit or running out of memory fails the image rather than falling back.
- **Estimate.** `GET /api/v1/jobs/estimate/?width=&height=&scale=` predicts the time from a measurement of this machine,
  with a range.

## What an import reads

A file goes in by its path (`POST /api/v1/images/import/`): at most 50 MB. Its header and EXIF are read in a worker with
5 seconds to finish (`parse_budget` past it); an EXIF block over 256 KiB in a JPEG, PNG, WebP or AVIF is refused
(`exif_too_large`). The EXIF fields are stored with tag names as keys and rationals as text such as `"28/10"`. A browser
draws no TIFF, so a TIFF's `file_url` and `thumbnail_url` are its 400 px thumbnail, null until it exists; the original
downloads through `images/{id}/download/`.

## AI-detection score

The scorer (`engine/packages/scoring/src/score.ts`, `heuristic-v2.1`) gives 0 (natural) to 1 (AI) as a weighted mean of
ten tests. It is stored on every uploaded image and every output, with the engine name. An image tagged with a non-sRGB
profile is measured on its sRGB copy. A test that fails scores 0.5.

The interactive `POST /api/v1/images/{id}/score/` takes images up to 25 MB and 50 megapixels; above that it answers 413,
pointing to batch scoring (`POST /api/v1/batches/{batch_id}/score/`), which runs as a task.

| Test | Weight |
| ---- | ------ |
| EXIF metadata | 0.15 |
| Frequency spectrum | 0.14 |
| Noise uniformity | 0.12 |
| Colour channel correlation | 0.12 |
| Edge sharpness consistency | 0.10 |
| JPEG artifacts | 0.08 |
| JPEG double compression | 0.08 |
| Chromatic aberration | 0.08 |
| Saturation distribution | 0.07 |
| Vignetting | 0.06 |

For PNG, WebP, AVIF, TIFF and multi-picture JPEG the two JPEG tests are skipped and the other weights are scaled up to
sum to 1.
