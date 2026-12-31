# Proofs

The proof suite: public images of every format and quality tier, through batches and jobs on the real engine,
measured with tools outside the app. Each scenario has an expected outcome that can be wrong and a set of baseline checks on every
output; every run writes a report with its numbers.

```
playwright.config.ts   the runner (no browser); stack.mjs starts the engine on port 8014
NN-*.proof.ts          the scenarios, by area (library, geometry, adjustments, presets, upscale, batches, tiers, safety)
lib/                   api client, library loader, scenario runner, oracles (sizes and pixels), metrics, report;
                       module.ts is what a module (a folder here with a lib/contrib.ts) may add
manifest/              what is pinned and planned: sources, derived variants, curation buckets (committed)
tools/                 library.mjs (fetch, plan, derive, verify, status, attribution), curate.mjs, seed-direct.mjs,
                       catalog.mjs, publish.mjs
ui/                    the UI proofs (`make test-proofs-ui`)
library/  runs/        the library and the run reports: NOT in git
```

`make proofs-library` once, then `make test-proofs` (`PROFILE=quick|standard|full`, `ONLY=<regex>`). Nothing deletes a library
file or a run.

## Quality tiers

Every file has a tier, so a result can be read as "this holds for social-media files" or "for professional files".

| Tier | What it stands for | In the library |
| ---- | ------------------ | -------------- |
| social | What a platform leaves of a photo: 320 to 1600 px, JPEG 50 to 70 or WebP 55, re-shared several times | `social-*` |
| consumer | A phone or compact: 8 to 16 MP JPEG with EXIF, GPS, Display P3 or orientation tags | `phone-*`, `orient-*` |
| prosumer | An enthusiast's camera: 16 to 30 MP, 4:4:4 or lossless, 16-bit and CMYK files | `federal-*`, `lossless-*`, `fmt-*`, `defect-*` |
| professional | Studio and expedition work: featured pictures to 45 MP, NASA | `landscape-*`, `urban-*`, `nasa-*` |

The `lossless-*` files are what the pixel-exact proofs use: 24 PNGs of 768x512 or 512x768, 8-bit RGB with no profile. Each is made from
a `federal-*` original, a photograph by the U.S. Fish and Wildlife Service or the U.S. Geological Survey whose own page says it is in the public
domain. What counts is that the file itself is stored without loss: the pixels the app reads are the pixels the oracle reads.

## Baseline checks

Every output is the format, the pixel size and the file size that the API says; follows the documented size arithmetic
(`lib/oracle.ts`); is the source's picture (a perceptual hash, or structural similarity); and carries no EXIF, GPS, XMP, IPTC, text
chunk or comment of the source, and no ICC profile on an sRGB job.

A scenario whose files are missing is skipped with the reason. One that reproduces a known gap in the app says so
(`Recorder.known`): its report line is KNOWN, not FAIL, until the gap is closed.
