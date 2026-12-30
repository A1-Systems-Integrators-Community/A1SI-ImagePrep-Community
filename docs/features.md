# What ImagePrep does

This is the full tour, grouped by what you might want to get done. Everything here is in the app today. For the exact
range of every option, see [the processing reference](reference/processing.md); for what is planned, see
[the roadmap](../ROADMAP.md).

- [How a batch works](#how-a-batch-works)
- [Resize, crop and convert](#resize-crop-and-convert)
- [Sizes for platforms, apps and websites](#sizes-for-platforms-apps-and-websites)
- [Correct a photo](#correct-a-photo)
- [Repair a scan](#repair-a-scan)
- [Enlarge a picture](#enlarge-a-picture)
- [Color profiles](#color-profiles)
- [Add a watermark, a border or padding](#add-a-watermark-a-border-or-padding)
- [Compare, trace and download](#compare-trace-and-download)
- [Keep a library](#keep-a-library)
- [The AI-detection score](#the-ai-detection-score)
- [Formats and limits](#formats-and-limits)

## How a batch works

Import images or a whole folder from the File menu, or drop them on the window. Put the ones you want to process
together in a batch, set the options, and choose Process All. The same options apply to every image in the batch.

![A batch of images with the processing options beside it](images/processing.webp)

Each run adds new variants and leaves the originals and earlier variants alone, so you can try a second set of options
and compare. You can save a set of options as a preset and load it again later.

While a job runs you see its progress and can cancel it; images that are already finished stay. If one file fails, the
job goes on and lists the failure. The app keeps the computer from going to sleep on its own while there is work to do.
Close the window during a job and the app moves to the tray until the job is done.

## Resize, crop and convert

There are five ways to resize:

| Mode               | What it does                                                            |
| ------------------ | ----------------------------------------------------------------------- |
| Fit                | keeps the proportions, inside the width and height you give, up or down |
| Fit, never enlarge | the same, but a smaller image keeps its size                            |
| Fill               | covers the target size and crops what sticks out, from the center       |
| Exact              | stretches to the size you give                                          |
| Percent            | scales by a percentage                                                  |

Resampling is Lanczos, bicubic, bilinear or nearest neighbor. You can also crop to an aspect ratio, such as 16:9, from
the center.

Output is JPEG, PNG, WebP or AVIF, at the quality you choose. For JPEG, WebP and AVIF you can set a target size in KB
instead: the app searches for the highest quality, up to the one you set, whose file fits. It doesn't go below
quality 30. If the file is still too big there, you get the quality-30 file, and the history records that the target was
missed.

Photos from a phone or camera are turned upright from their EXIF orientation before anything else happens. After that
you can rotate by 90, 180 or 270 degrees or by any angle, flip, and straighten a tilted image automatically.

## Sizes for platforms, apps and websites

The Load Preset menu has 71 sizes. Picking one fills in the size, the format and, where it applies, the upload limit.

| Group                    | Number | Examples                                                               |
| ------------------------ | ------ | ---------------------------------------------------------------------- |
| App icons                | 19     | iOS and iPadOS, Google Play, Android launcher densities, web app       |
| Splash and launch images | 9      | Android splash icon, iPhone and iPad launch images                     |
| Posts                    | 9      | Instagram, Facebook, X, LinkedIn, YouTube thumbnail, TikTok, Pinterest |
| Banners and covers       | 9      | LinkedIn, X, YouTube, Facebook, Reddit, GitHub social preview          |
| Profile photos           | 8      | LinkedIn, X, GitHub, YouTube, Facebook, Instagram, Bluesky, Mastodon   |
| Responsive widths        | 7      | 320 to 1920 px wide, for `srcset`                                      |
| Web avatars              | 4      | 96 to 400 px                                                           |
| Blog covers              | 4      | Medium, Hashnode, Substack, Dev.to                                     |
| Link previews            | 2      | Open Graph, X large card                                               |

The X and Instagram profile photos come out as circles with transparent corners. The responsive widths never enlarge an
image. A batch can be downloaded for LinkedIn, X, Facebook, Instagram or YouTube. For each image, that packs the outputs
in that platform's sizes, or the original when there are none.

Platforms change their sizes. The list is one file,
[`platform-presets.ts`](../engine/packages/jobs-api/src/platform-presets.ts), and the app icon, launch image and
responsive sizes in it link to where they come from. A correction with a source is a good first contribution.

## Correct a photo

**Exposure and tone.** Brightness, contrast, exposure in stops, gamma, shadows, highlights, and tone curve presets.
Automatic levels, contrast, white balance and histogram equalization.

**Color.** Saturation, vibrance, temperature and tint.

**Noise and sharpness.** Six denoising methods: bilateral, non-local means, Gaussian, median, wavelet and total
variation. Sharpening with an amount and a radius, clarity for local contrast, and a separate deconvolution step for
optical blur.

**Lens and air.** Chromatic aberration, vignetting, barrel and pincushion distortion, purple fringing and haze.

**Extras.** Red-eye correction, which finds the eyes with a face model that runs on your computer, and film grain.

The steps always run in the same order, whatever order you set them in.
[The reference](reference/processing.md#step-order) lists it.

## Repair a scan

These are for prints, printed pages, books and film:

- Auto-trim removes the scanner bed and white margins, and deskew straightens the page.
- Dust and scratch removal and despeckle clean up small marks.
- Descreen removes the halftone dots of a printed picture, and moiré removal the pattern that scanning it can leave.
- Remove Color Cast corrects the yellow, brown or cyan of an aged print. Restore Faded brings back contrast and color.
- Invert Negative turns a color negative into a positive.
- Content Dewarp flattens the curve of a page near a book's spine.
- Binarize makes text pages plain black and white.

If you scan for an archive, read [the limits](#formats-and-limits) first. Processing is 8 bits per channel, TIFF is read
but not written, and outputs don't carry the scan's metadata. Your original scan is kept as it was.

## Enlarge a picture

Upscaling makes an image 2, 3 or 4 times larger with Real-ESRGAN x4plus, a neural network that runs on your computer. It
uses CoreML on a Mac and DirectML on Windows where they are available, and the processor otherwise.

![A window in a thatched roof enlarged four times: soft with Lanczos on the left, sharper with Real-ESRGAN on the right](images/upscale.webp)

It takes time, so the app measures how fast the model runs on your computer and shows an estimate with a range before
you start. As one data point, a 1414 x 1414 image enlarged 4 times took 34 seconds with CoreML on an Apple silicon Mac.
Without an accelerator, a 512 x 512 image took 41 seconds on the same machine
([measurements](reference/engine-upscale.md#speed-and-memory-macos-arm64-12-cores-shared-with-other-work-one-process-each)).

The model takes inputs up to 2 megapixels. Above that the app tells you it would use Lanczos, plain resampling that is
faster and softer, and asks you to agree first. If it has to fall back during a job, the history says why.

The network fills in detail that looks plausible. It doesn't recover what the camera missed, so be careful with faces,
text and anything used as evidence. It works in tiles of 128 pixels, and on a fine, even texture such as thatch or gravel
you may notice where two tiles meet.

## Color profiles

By default the output is sRGB with no embedded profile, which is what browsers and most platforms assume. An image with
another profile is converted.

Choose Display P3 or Adobe RGB and the whole job works in that space: the source is converted once when it is read, the
steps run on those values, and the profile is embedded in the output, in all four formats. Some platforms strip the
profile on upload, and the picture then looks dull. For those, stay with sRGB.

## Add a watermark, a border or padding

You can add a text watermark in one of seven positions with the opacity you choose, a border of a given width, and
padding to a square or to five other common proportions. You can also set the DPI that JPEG and PNG files report. It is
only a label; it doesn't change the pixels.

## Compare, trace and download

![An original and its processed version under a draggable divider, with the differences listed beside them](images/image-view.webp)

Open an image to see its original, its variants, a comparison and its history. The comparison puts the original and a
variant under a divider you drag, and lists what changed in size, dimensions and format. It also sets the AI-detection
score of the two side by side, test by test. The change is green where the variant scores lower and red where it scores
higher.

![The History tab: each step with its result, duration and time](images/history.webp)

The History tab lists each step that ran, with its result, how long it took and when. It also says when an enlargement
fell back to Lanczos, and why. The values you chose are kept with the job, as a frozen copy of all its options, so
editing a preset later doesn't change the record of an old job.

Download an original, all variants of one image, a job's outputs or a whole batch, as a ZIP where there is more than one
file. File names carry the preset and the size, for example `photo_Responsive 1920w_900x600.webp`.

Outputs carry none of the source's EXIF, GPS or XMP. That includes copyright and caption fields.

## Keep a library

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/library-dark.webp">
  <img src="images/library.webp" width="100%" alt="The ImagePrep library: a grid of image thumbnails, with folders and batches in the sidebar">
</picture>

Images live in folders and can have colored tags. You can search by file name, note or tag, and filter by file type, tag, date
and AI-detection score. The details panel shows the file's facts and its EXIF. A picture that a folder already holds is
skipped when you import it there again.

What you delete stays under Recently deleted for 30 days.

ImagePrep copies its database once a day and keeps the last three copies, and you can restore one from the File menu.
Those copies don't include the image files. For a full copy, or to move to another computer, Export Library writes your
images, variants and history to one `.imageprep` file that you can import again.

You can keep separate libraries as profiles. Each can have a password, a recovery code and an automatic lock. The
password is a privacy screen, not encryption: someone who can open your files on disk can still open the images.

The app follows your system's light or dark setting and its accent color. You can also fix it to light or dark.

## The AI-detection score

Every image and every output gets a score from 0% (typical of a photograph) to 100% (typical of a generated image). It is
a weighted average of ten tests, and the app shows each one with its result and weight: metadata, frequency spectrum,
noise, color channel correlation, edge sharpness, JPEG artifacts, double compression, chromatic aberration, saturation
and vignetting.

It is a heuristic, and it can be wrong in both directions. A JPEG whose metadata was stripped scores higher on the
metadata test, whoever made it. Editing, resizing and recompressing move the score too.

We scored 14 public pictures, most of them photographs and NASA images, and none of them AI-generated. As downloaded they
came out between 37% and 57%, which the app calls a mid-range score. The same pictures, made smaller and without their
metadata, came out between 49% and 68%, and some counted as a high score. So a middling or even a high score is normal
for a real photograph, and the app says so beside it. The score is most useful for comparing versions of one picture.

Use it to decide which pictures to look at more closely. Don't use it to accuse anyone, and don't treat a low score as
a guarantee.

## Formats and limits

| What                    | Limit                                                                       |
| ----------------------- | --------------------------------------------------------------------------- |
| Reads                   | JPEG, PNG, WebP, AVIF, TIFF                                                 |
| Doesn't read            | camera raw, HEIC, GIF, PDF, video                                           |
| Writes                  | JPEG, PNG, WebP, AVIF                                                       |
| File size               | up to 50 MB                                                                 |
| Image size              | up to 50 megapixels and 10,000 px a side, for the source and for the result |
| Target width and height | up to 8,192 px                                                              |
| Upscaling model         | inputs up to 2 megapixels                                                   |
| Precision               | 8 bits per channel; 16-bit images are reduced, and that is recorded         |
| CMYK                    | converted to RGB, through the embedded profile when there is one            |
| Systems                 | Windows 11 (x64), macOS (arm64), Linux (x64)                                |
