# The upscale package (`engine/packages/upscale`)

Real-ESRGAN x4plus on ONNX Runtime, with the tiling, the progress and cancel, the estimate and the task limits. Its
output is checked against stored PyTorch output,
kept in `engine/packages/upscale/test/fixtures/` and made by `engine/tools/record-references.py`; "the recording" below means that.

## What it does

An upscale by 2, 3 or 4 runs Real-ESRGAN x4plus on ONNX Runtime in 128 px tiles with a 10 px overlap, as the
recording was tiled, in a worker child of the `upscale` kind. A 2x or 3x request resizes the x4 output down with Lanczos;
an alpha channel is resampled alone and put back. The step falls back to the resampling in `pixels` only for a reason
that goes into its history: `model_missing` (no model file, one that does not match its pin, or one that will not load),
`input_too_large` (over 2 MP) or `model_failed` (inference failed or the worker crashed). Never after a cancel, and never
for time: the task's own limit (sized from the estimate) fails the image.

| Part                      | `src/`                                                      | Checked by                                        |
| ------------------------- | ----------------------------------------------------------- | ------------------------------------------------- |
| The network               | `pth.ts` (reader), `onnx.ts` (writer), `model.ts` (pins)    | `convert.test.ts`, `model.test.ts`                |
| Tiling, rounding          | `tiles.ts`                                                  | `tiles.test.ts` (exact stitching), `reference.test.ts` |
| Providers                 | `session.ts`: CoreML, DirectML, CPU, fallback               | `session.test.ts`                                 |
| The worker's work         | `handler.ts`, `worker/upscale.ts`                           | `handler.test.ts`, `worker.test.ts`               |
| The step, fallback, cancel | `host.ts` (`runUpscale`, `calibrate`)                       | `worker.test.ts`                                  |
| Progress and cancel       | `progress.ts` (`ImageProgress` over two ports)              | `progress.test.ts`                                |
| Estimate, task limits     | `estimate.ts`                                               | `estimate.test.ts`                                |

## The model file

`make engine-model` (`node engine/tools/upscale-model.mjs`) writes `models/realesrgan-x4plus.onnx` (66,942,912 bytes,
SHA-256 `da1c7a8bf991c8e306a58a73e8f868e8c150d31717464b009069cc6bbaba22de`). It reads
`models/RealESRGAN_x4plus.pth` when that is the pinned checkpoint (SHA-256 `4fa0d389...82f1`), else downloads it from the
same release URL over HTTPS with the size pinned (67,040,989 bytes, a longer body is cut off), ten minutes, a redirect
only to HTTPS, and its hash checked. The checkpoint is a zip of stored entries and a pickle; the reader allows three
globals (`OrderedDict`, `_rebuild_tensor_v2`, `FloatStorage`) and the opcodes a state dict uses, so no code from the file
runs. The writer emits the graph PyTorch's ONNX export makes for `RRDBNet` (opset 17, Conv, LeakyRelu, Concat, Mul, Add and
a nearest Resize, dynamic height and width), so the bytes depend only on the weights. A failed download is a warning and
the upscale uses Lanczos; bytes that do not match a pin stop the build. The worker reads the model file once, checks its
hash on those bytes, and opens the session from them. **The packaged app ships the file**
(`dist/models/`; the worker's `readPaths` names its folder); without it the upscale uses Lanczos, logged
once, with `model_missing` in the history and the estimate.

## Against the recording (PyTorch)

Numbers from `reference.test.ts`, macOS arm64:

| Case (132 x 130 input, four tiles, two of them 4 and 2 px wide) | Peak difference | Mean   |
| --------------------------------------------------------------- | --------------- | ------ |
| Real-ESRGAN x4plus, CPU                                         | 1 level (84 of 823,680 values) | 0.0001 |
| Real-ESRGAN x4plus, CoreML                                      | 4 levels        | 0.133  |
| Small seeded network, x4, CPU                                   | 1 level         | 0.00002 |
| Small seeded network, x3 (Lanczos down), CPU                    | 2 levels        | 0.031  |

CPU is the first "done when". CoreML computes in float16 (measured above; accepted.json U-01).

**DirectML, first run on a real GPU** (2026-12-29: Intel UHD 620, driver 31.0.101.2135, Windows 11, ONNX Runtime 1.31.1):

| Tile (height x width) | First of its size | Next | On the CPU |
| --- | --- | --- | --- |
| 148 x 148 | 4 to 10 s | 3.0 s | 8 s |
| 148 x 100, 148 x 80 | 10 s, 17 s | 2.8 s, 2.2 s | |
| 148 x 48, 148 x 36 | 13 s, 8 s | 1.4 s, 0.8 s | |
| 148 x 32, 148 x 24, 130 x 14, 12 x 132 | never: ended after 60 s to 14 minutes, one core busy and the GPU idle | | 2 s |

So it compiles the network for each size, and does not come back from a tile of 32 px or less on a side; a session made for that one size (`freeDimensionOverrides`)
does not either. The reference's edge tiles are that narrow when a side is 1 to 22 px over a multiple of 128. **DirectML therefore gets every tile at one size**: the 148 px
window of an edge tile is moved inside the picture (accepted.json U-05), and a picture under 64 px on a side runs on the CPU. On the reference case:

| Compared | Peak difference | Mean |
| --- | --- | --- |
| DirectML and the CPU, both with tiles of one size (2026-12-29, another picture of that size) | 1 level | 0.0001 |
| Tiles of one size and the picture in one piece (CPU) | none | 0 |
| The reference's tiles and the picture in one piece (CPU) | 42 levels, those over 8 all in the last 14 px | 0.1690 |

The seam is the reference's: its last tile sees 14 px of the picture. CoreML and the CPU keep it, to stay the recorded output. A machine without a Direct3D 12 device
opens no session: the CPU runs and the history gives the reason (`provider_fallback`). **ONNX
Runtime cannot say which provider ran:** `provider` in the history is the one the session was opened with, so a session
that opens and then runs its nodes on the CPU is invisible (CoreML took 1,022 of 1,024 nodes here; nothing reports it).

## Speed and memory (macOS arm64, 12 cores shared with other work, one process each)

| Case                                                      | Time per interior tile (148 px) | Peak RSS |
| --------------------------------------------------------- | ------------------------------- | -------- |
| CPU, 1, 2, 4, 8 threads                                   | 10.0, 5.2, 2.7, 2.1 s           |          |
| CPU, 512 x 512 x4 (16 tiles, 2048 x 2048 out)             | 41 s in all                     | 789 MiB  |
| CoreML, 1414 x 1414 x4 (144 tiles, 5656 x 5656 out)       | 0.26 s; 34 s in all             | 1,883 MiB |
| CoreML, 1414 x 1414 RGBA x2                                | 32 s                            | 1,705 MiB |

The thread rule (`inferenceThreads`: the cores less a quarter, shared by the pipeline workers, at most 4:
threads past 4 buy about 20%). The worker's memory cap (`upscaleMemoryBytes`) is the session (CPU 768 MiB, CoreML 2 GiB,
DirectML 1.5 GiB) plus the source, the x4 canvas, the output and the alpha's copy, and Node. The 2 MP cap keeps the
output at 32 MP, inside the 50 MP limit.

## Progress, cancel and estimate

- **Progress:** the worker sends `{done, total}` before each tile and once at the end; the host hands them to the step's
  `onTile`, which the task points at `ImageProgress.tile` (a cancel check each tile, a write at most once a second, the
  seconds left from the step's own clock, the upscale 90% of the image). `ImageProgress` talks to the database through
  two ports (`write`, `isCanceled`); a busy database skips a write and never fails the image. The task wires the ports.
- **Cancel:** the job's signal, or an `onTile` that throws `TaskCanceled`, aborts the worker (it stops at its next tile,
  and is killed three seconds later if a tile is still running), the folder goes, nothing is kept, and the step throws
  `TaskCanceled`. No Lanczos after a cancel.
- **Estimate:** `estimateUpscale` and `taskLimits` size a task from a measurement; the provider is part of the setting a
  measurement is valid for. `calibrate` is the measurement (a worker op: a warm-up and two timed padded
  tiles of gray); the route that queues it once in ten minutes and answers `calibrating` is `jobs-api`'s.

## Differences from the recording

The recording is PyTorch on the CPU. Kept in `accepted.json`: U-01 the accelerators' output, U-02 the history
parameters carry `provider` and `provider_fallback`, U-03 the alpha channel is enlarged by libvips, U-04 a model
file that does not match its pin is not loaded, U-05 DirectML's tiles of one size.
