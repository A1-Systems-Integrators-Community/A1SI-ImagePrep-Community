# The cv package (`engine/packages/cv`)

The OpenCV-derived steps (denoise, lens corrections, scan clean-up, deskew) and face detection, with their ports of the
OpenCV and scikit-image calls they make. Its numbers are checked against the stored golden output in `engine/conformance/`; "the recording"
below means that output.

## What is in it

| Part                                                    | `src/`                                                        | Checked against the recording by                   |
| ------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------- |
| Denoise: bilateral, NLM, Gaussian, median, wavelet, TV  | `denoise.ts`, `nlm.ts`, `restoration.ts`, `blur.ts`, `median.ts` | goldens (10 cases), kit                        |
| Dehaze, chromatic aberration, vignette, distortion, purple fringe | `lens.ts`, `remap.ts`                               | goldens (9 cases), kit                             |
| Despeckle, dust, moire, descreen, auto trim, color cast, faded photos, binarize, negative, dewarp | `scan.ts`, `threshold.ts`, `morph.ts` | goldens (20 cases), kit                          |
| Deskew                                                  | `deskew.ts`, `hough.ts`                                       | goldens (3 cases), kit (Hough segments)            |
| Faces, eyes, face-aware crop                            | `faces.ts` (YuNet on ONNX Runtime)                            | `faces.test.ts`; A-C01, A-C02                      |

Every step is registered with `pixels`' pipeline by `registerCvSteps(registerStep, registerEyeDetector, log)`.

## The opencv-js coverage table

"opencv-js" is `@techstark/opencv-js` 5.0.0-release.1 (OpenCV 5.0.0's own `opencv.js`, 13 MB, an
asynchronous WASM start); "has it" is whether the build registers the name (read from the names in the shipped file, not
by running it). The recording was made with OpenCV 5.1.0 and scikit-image 0.26.

| Call the steps make                                       | In opencv-js 5.0 | The engine                                                         | Against OpenCV 5.1                                                  |
| --------------------------------------------------------- | ---------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `cvtColor` RGB/BGR to gray                                | yes              | `scoring.grayCv`, the fixed-point coefficients                     | exact                                                               |
| `cvtColor` to and from HSV                                | yes              | `pixels.rgbToHsv8`, `hsv8ToRgb`                                    | exact, but for a level of saturation on a few colors (A-P07)        |
| `cvtColor` to and from Lab (sRGB)                         | yes              | `pixels.rgbToLab8`, `lab8ToRgb`                                    | forward exact; back within 3 levels on 0.3% of values (A-P02)       |
| `cvtColor` `LBGR2Lab` and `Lab2LBGR` (NLM)                | yes              | the same pair with a linear-light table (`linear`)                 | forward exact; back within 1 level                                  |
| `split`, `merge`                                          | yes              | channel planes (`planes.ts`)                                       | n/a                                                                 |
| `GaussianBlur` (uint8, float)                             | yes              | `blur.gaussianBlur8` (fixed point), `scoring.gaussianBlur` (float) | uint8 exact                                                         |
| `medianBlur` (3 to 21)                                    | yes              | `median.ts`, a sliding histogram                                   | exact                                                               |
| `bilateralFilter` (8-bit color, float plane)              | yes              | `blur.bilateral8`, `bilateralFloat`                                | within 1 level on under 1% of samples                               |
| `fastNlMeansDenoisingColored` (and `fastNlMeansDenoising`) | **no**          | `nlm.ts`: OpenCV's integer algorithm, loops reordered              | the L and ab planes exact; the Lab round trip within 1 level        |
| `getStructuringElement`, `erode`, `dilate`, `morphologyEx` | yes             | `morph.ts`: rectangles (van Herk), the 3 x 3 ellipse (a cross)    | exact                                                               |
| `Canny`                                                   | yes              | `scoring.canny`                                                    | exact                                                               |
| `HoughLinesP`                                             | yes              | `hough.ts`, with `cv::RNG` and float32 trigonometry               | the same segments on three documents                                |
| `remap`: INTER_LINEAR with float maps                     | yes              | `remap.sampleLinearFloat`                                          | exact (OpenCV 5 interpolates at the exact position)                 |
| `remap`: INTER_LANCZOS4                                   | yes              | `remap.sampleLanczos4`, OpenCV's 15-bit table                      | exact                                                               |
| `undistort` (`initUndistortRectifyMap`)                   | `undistort` yes, the map **no** | `remap.undistort`: the map in double, fixed-point linear | within 1 level                                                      |
| `threshold` with Otsu                                     | yes              | `threshold.thresholdOtsu`                                          | exact                                                               |
| `adaptiveThreshold` (Gaussian, C 2)                       | yes              | `threshold.adaptiveGaussian`, the float kernel                     | exact                                                               |
| `addWeighted`                                             | yes              | `scan.descreen`, float32 weights                                   | exact                                                               |
| `createCLAHE` (`apply`)                                   | **no** (class `CLAHE` only) | `scoring.clahe`, now padding as OpenCV does              | within 1 level on under 1% of samples                               |
| `CascadeClassifier` (face, eye)                           | **no**           | YuNet on ONNX Runtime                                              | a different detector: A-C01, A-C02                                  |
| 2-D FFT, inverse and shift (moire)                        | n/a              | `scoring.fft2Planes`, float32 planes, `roll` in place              | the goldens (SSIM 1 on the case)                                    |
| scikit-image `denoise_wavelet` (Haar, BayesShrink, soft)  | n/a              | `restoration.denoiseWaveletPlane`                                  | the golden (identical samples)                                      |
| scikit-image `denoise_tv_chambolle`                       | n/a              | `restoration.denoiseTvPlane`                                       | the golden (one sample in a level)                                  |
| scikit-image `threshold_sauvola`                          | n/a              | `threshold.sauvola`, exact window sums                             | exact                                                               |
| Autocontrast, color enhance, invert                       | n/a              | `pixels.autoLevels`, `scan.enhanceColor`, `255 - v`                | exact                                                               |

The table is closed: every row has a port with its measure. The 5.0 build lacks four of the calls (NLM, `createCLAHE`,
`initUndistortRectifyMap`, `CascadeClassifier`); the engine would have needed ports for those either way.

## Why no opencv-js

- Its `Mat`s are whole images in a WASM heap that grows and is never returned (dehaze and moire would need float64;
  the engine's memory rule forbids both).
- A 13 MB community repackaging with an asynchronous start, for calls that are 20 to 150 lines each.
- Ports checked on the recording are the stronger guarantee: most are sample-exact.

## Memory and time

`node engine/test/perf/cv.mjs --mp 50` and `--mp 12` (macOS arm64, 12 cores, Node 24.24.0, 2026-12-31, a noisy synthetic photo,
one process per step; the figure is the peak RSS over the input raster):

| Step (50 MP)             | Time    | B/px | | Step (12 MP)                 | Time   | B/px |
| ------------------------ | ------- | ---- | - | ---------------------------- | ------ | ---- |
| wavelet                  | 2 s     | 20.7 | | bilateral                    | 7 s    | 1.6  |
| TV (Chambolle)           | 76 s    | 26.2 | | NLM, 4 threads (50 MP: 75 s) | 1.5 s/MP | 14   |
| median (7 x 7)           | 20 s    | 7.0  | | Gaussian, descreen           | 2 s    | 12   |
| dehaze                   | 13 s    | 14.0 | | purple fringe, restore faded | 1 to 2 s | 10 to 14 |
| moire                    | 58 s    | 28.4 | | CA, distortion               | 1 s    | 3    |
| despeckle                | 16 s    | 9.8  | | deskew, Sauvola              | 0.1 to 2 s | 5 to 12 |
| dewarp                   | 26 s    | 12.6 | | faces                        | 0.1 s  | 4    |

Wavelet, TV and moire work one channel at a time in float32 planes (the rule); the others hold at most 16 B/px
(purple fringe at 50 MP).
Admission (`pixels` `limits.ts`) estimates 40 B/px for those three (measured 18 to 31) and 16 for the rest. **Non-local means runs in worker threads**: up to 4 `eval` threads, each a stripe of rows over
`SharedArrayBuffer` planes (nothing copied), output byte-identical to one thread (a test). Measured on a 14-core Mac
under other work (load 4 to 8), 4 threads: **12 MP 18 s (68 s on one thread), 50 MP 73.8 s, peak 834 MiB, +636 MiB over
the input, 13.3 B/px: the same memory as one thread** (a thread adds its column sums, 441 ints per image column, and a
base of about 40 MiB). The count is the cores less a quarter over the pipeline workers (the host says how many in the request:
`registerCvSteps(..., {pipelineWorkers})`; a worker has no environment variable to read, `procs` passes it none; two until
told), at most 4, cut so the threads' own memory stays within an eighth of the machine's memory per worker, and
never more than a stripe of 32 rows each; the host can fix it (`setNlmThreads`). So a 4-core machine with two workers
runs one thread (about 5.7 s per megapixel, about 290 s at 50 MP), a 6 to 8-core one two or three and a 12-core one
four; all are inside an image task's soft limit of 18 s a megapixel. **One stripe is a thread too**, so the main thread
hears a cancel on any image; the thread's start costs 13 to 50 ms on images from 64 x 48 to 1000 x 64, which is why no
synchronous path is kept. A cancel
terminates the threads at once; a host kill ends the process with them. The threads are `eval` workers (the stripe
kernel's own source): a `pipeline` worker's permission model reads only its entry, folder and `readPaths`, so a file
worker would need a path granted and shipped; `--allow-worker` is already passed for the watchdog, and a test runs the
threads under those flags (and shows `new Worker` is refused with `ERR_ACCESS_DENIED` without it). OpenCV's SIMD with
every core is faster still (not timed here): A-C05. A `deskew` that would turn a 50 MP image past the pixel limit is refused.

## Differences from the recording

| Id    | What                                                                                                                                      |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A-C01 | Faces from YuNet: the box, so the face-aware crop's window, differs by a few pixels (no option asks for that step yet).          |
| A-C02 | Eyes from YuNet's landmarks: both pupils of the portrait are corrected where the Haar eye cascade found one; on a crew of eight all 16 red pupils are corrected where the cascade's boxes hold 6, and on a three-quarter face both where it found none; no false eyes on a landscape. |
| A-C03 | Dehaze's atmospheric light breaks ties among equal dark-channel values by index (their order in the recording is unspecified); NLM's Lab round trip: both held to a bound by their cases. |
| A-C04 | `binarize_block_size` over 999 is refused for the adaptive and Sauvola methods (an unbounded size would be 6e10 operations at 5001 on 12 MP). |
| A-C06 | A `strength` outside 0 to 100 is clamped to it (unbounded, 1e12 would ask for a kernel of 6e9 taps); a distortion coefficient saturates in the remap as OpenCV's does. |
| A-C05 | Non-local means in 4 threads is 1.5 s per megapixel (50 MP in 74 s); OpenCV's SIMD and all its cores are faster (not timed here). With fewer threads it is slower, one thread about 5.7 s per megapixel; an image task's soft limit is 18 s a megapixel (A-J09). |

Also in the goldens, within class V and not worth an entry: the float32 means of the gray-world cast, float32 storage in
wavelet and TV (a sample on the truncation edge goes the other way), and the argmax of the dewarp's smoothed projection
on exact ties.

## The model

YuNet 2023mar, OpenCV Zoo (MIT, `assets/YUNET-LICENSE.txt`), 232,589 bytes, SHA-256
`8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` (also the Git LFS object id). The packaged app ships it
in `dist/assets/`, which the bundled `pipeline` worker finds from its own file and may read. Fixed 640 x 640 input; faces under about 1/64 of the image side are not found. Missing or altered: the step
fails with "The face detection model is missing from this installation." or "does not match", and the log says so once.

## The recorded data

`conformance/cv/` and `conformance/fixtures/cv/`. The fixtures that come from real photos are small copies of
the photos in `engine/conformance/fixtures/SOURCES.md`; the documents, the fringes and the red pupils are generated.
`engine/tools/record-references.py` makes those copies and records what OpenCV 5.1, scikit-image 0.26 and Pillow 13 give on
them; no engine code takes part. The outputs of the other fixtures (documents, faces) are frozen.
