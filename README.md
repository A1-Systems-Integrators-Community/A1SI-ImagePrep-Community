# A1SI ImagePrep Community

ImagePrep is a desktop app that processes images in batches: resize, convert, correct, clean up scans, watermark and
enlarge. It runs on your own computer, the AI upscaling model included, and makes no network calls. Your originals
stay as they were, and every output comes with a record of the steps that made it.

This is the Community version: free, open source under the Apache License 2.0, and maintained by its community.

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![CI Backend](https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community/actions/workflows/ci-backend.yml/badge.svg?branch=main)](https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community/actions/workflows/ci-backend.yml)
[![CI Build](https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community/actions/workflows/ci-build.yml/badge.svg?branch=main)](https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community/actions/workflows/ci-build.yml)
![Platforms: Windows 11 x64, macOS arm64, Linux x64](https://img.shields.io/badge/platforms-Windows%2011%20%7C%20macOS%20arm64%20%7C%20Linux%20x64-lightgray)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/library-dark.webp">
  <img src="docs/images/library.webp" width="100%" alt="The ImagePrep library: a grid of image thumbnails, with folders and batches in the sidebar">
</picture>

This is version 0.1.0. There are no installers to download yet, so for now you
[build it from source](#build-and-run-it).

## What is different about it

Online image tools ask you to hand over your pictures first. Scripts keep them at home, but leave you with a folder of
files and no record of how each one was made. ImagePrep is built to avoid both problems, and to be careful with files
that come from strangers.

**Your pictures stay on your computer.** There is no account, telemetry or update check. The processing engine has no network
port, and the networking of the app's built-in browser is pointed at a proxy that doesn't exist
([`offline.ts`](desktop/src/policy/offline.ts)).

**You can trace an output back.** A job keeps a frozen copy of every option it ran with. Each step is recorded with how
long it took, and with what the engine decided by itself, such as the JPEG quality that met a size target. If the
upscaling model couldn't run and the app enlarged with Lanczos instead, the history says so and gives the reason.

**Originals are never rewritten.** Importing copies the file into the library, and each output is saved as a variant
beside it. Outputs carry none of the source's EXIF, GPS or XMP, so a published photo doesn't give away where it was
taken. Copyright fields go too.

**Files are not trusted.** The size, and the memory a job would need, are checked from the file's header before a pixel
is decoded. Decoding happens in separate worker processes with time and memory limits.
[How it works](docs/how-it-works.md) says what that protects against and what it doesn't.

## What you can do with it

- Resize, crop, rotate, convert and compress a folder of photos in one run, as JPEG, PNG, WebP or AVIF.
- Give the app a file size in KB, and it searches for the highest quality that fits.
- Pick from 71 ready-made sizes: social posts, profile photos and banners, iOS and Android app icons, launch images,
  `srcset` widths, link previews and blog covers.
- Clean up scans of old prints, pages and negatives: straighten, trim the scanner bed, remove dust and halftone dots,
  bring back faded color, flatten the curve of a book page.
- Enlarge a picture 2, 3 or 4 times with Real-ESRGAN. The app shows a time estimate, measured on your computer, before
  you start.
- Work in Display P3 or Adobe RGB instead of sRGB, with the profile embedded in the output.
- Keep it all in a library with folders, tags, search, a before-and-after view, backups and export.

[The feature tour](docs/features.md) covers all of it.

![A batch of images with the processing options beside it](docs/images/processing.webp)

## What it shows you

Put the original and any variant side by side and drag the divider. Next to them the app lists what changed: file size,
dimensions, format, and the AI-detection score with the ten tests behind it. The change is green where the score went
down and red where it went up, so you can see what a resize or a sharpening pass did to each test.

![An original and its processed version under a draggable divider, with the file changes and the before-and-after result of all ten AI-detection tests](docs/images/image-view.webp)

The score is a heuristic, not a verdict. It measures things like noise, edges and metadata, and ordinary photographs
usually land in the middle of the scale. [The feature tour](docs/features.md#the-ai-detection-score) has the numbers we
measured.

Below is the same detail enlarged four times, with plain Lanczos resampling and with Real-ESRGAN. Both came out of the
app.

![A window in a thatched roof enlarged four times: soft with Lanczos on the left, sharper with Real-ESRGAN on the right](docs/images/upscale.webp)

## Limits

| What                                  | Limit                                                           |
| ------------------------------------- | --------------------------------------------------------------- |
| Reads                                 | JPEG, PNG, WebP, AVIF, TIFF. No camera raw, HEIC or GIF.        |
| Writes                                | JPEG, PNG, WebP, AVIF                                           |
| Largest image                         | 50 MB, 50 megapixels and 10,000 px a side                       |
| Largest input for the upscaling model | 2 megapixels; above that the app offers Lanczos                 |
| Precision                             | 8 bits per channel; 16-bit files are reduced when they are read |

## Build and run it

You need Git, `make`, `openssl`, `curl` and Node 22 (22.14 or later) or 24, on macOS (arm64) or Linux (x64). On
Windows 11 the checkout lives in WSL and the app runs from a copy on the Windows side: follow [the Windows
guide](docs/reference/windows-mirror.md).

```bash
git clone https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community.git
cd A1SI-ImagePrep-Community
make setup         # packages, a pinned Node and the upscaling model (downloads)
make desktop-dev   # start the app
```

`make desktop-package` builds an unsigned installer for the system you are on, and `make help` lists the rest. If setup
or the first start fails, look at [Operations](docs/reference/operations.md#a-new-workstation).

## Roadmap for 2027

None of this exists yet. It is what we want to work on next:

- image compositing and memory book layout
- screen-shows, printing, and color profiles for monitors and printers
- import from photo libraries, duplicate removal, and AI captions
- filtering and managing videos, full-motion images, screen captures and icons

[`ROADMAP.md`](ROADMAP.md) says what each one is for. To change what gets built, open
[an issue](https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community/issues) or join
[the discussions](https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community/discussions).

## Working on the code

The app is TypeScript throughout, and no Python ships in it. [`CONTRIBUTING.md`](CONTRIBUTING.md) explains how to test
and send a change; commits are signed off under the Developer Certificate of Origin, and there is no CLA.

| Path        | What is in it                                                            |
| ----------- | ------------------------------------------------------------------------ |
| `engine/`   | the processing engine: Node 24, Fastify, SQLite, sharp, ONNX Runtime     |
| `frontend/` | the interface: React 19, Vite, MUI                                       |
| `desktop/`  | the Electron shell and the installers                                    |
| `e2e/`      | the end-to-end suite, and the proof suite that measures real outputs     |
| `docs/`     | [the documentation](docs/README.md), with the reference for every option |

Questions go where [`SUPPORT.md`](SUPPORT.md) says, and vulnerabilities are [reported privately](SECURITY.md).
[`GOVERNANCE.md`](GOVERNANCE.md) covers who decides what, [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) how we treat each
other, and [`CHANGELOG.md`](CHANGELOG.md) what changed.

## License

[Apache License 2.0](LICENSE). The pictures on this page were taken in the app, with
[public domain and CC0 photographs](docs/images/SOURCES.md). The license covers the code, not the name or the logo: see [`TRADEMARK.md`](TRADEMARK.md)
before you publish a fork. [`NOTICE`](NOTICE) and `engine/notices/` list the third-party software the app is built on.
