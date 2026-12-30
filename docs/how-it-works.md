# How ImagePrep works

This page explains the main design decisions and the reasons for them. The [reference documents](README.md) have the
details, and each section links to the one it draws on.

## Three parts on one computer

The app has three parts. A desktop shell, built on Electron, owns the window, the menus and the file dialogs. The
interface is a web page inside that window. The engine is a separate Node process that holds the library and does the
processing, with SQLite for its data and ordinary files for the images.

The page never touches your disk. It asks the shell, and the shell passes the request to the engine over a private
socket (a named pipe on Windows). [Architecture](reference/architecture.md) follows a request and a job through all
three.

## No network

The engine opens no network port. When it starts, the shell gives it a random token that is good for that launch only,
and the engine refuses any request without it. The token goes in through standard input, because command-line arguments
and environment variables can be read by other programs.

The page is built with web technology, so its networking had to be closed on purpose. A content policy and a request
filter block ordinary requests, but WebRTC gets past both. So the app sends every connection the built-in browser might
make to a proxy that isn't there, and makes every name lookup fail. The comment in
[`desktop/src/policy/offline.ts`](../desktop/src/policy/offline.ts) explains it.

Nothing in the app checks for updates or reports usage. One library we ship would: the builds of ONNX Runtime, which
runs the two models, send usage data to Microsoft unless they are told not to. The engine tells them not to in every
worker it starts, and a test fails if an update of the library drops that switch.

Building from source is different: `make setup` downloads the
npm packages, a pinned version of Node and the upscaling model, and checks Node and the model against fixed hashes.

## A picture is untrusted input

Image files are a common way to attack a program. The formats are complex, the decoders are large, and people open files
from anywhere. A tiny file can also claim to be an enormous picture and use up a computer's memory.

The engine reads the header first. If the file is over 50 MB, 50 megapixels or 10,000 pixels a side, or if the job would
need too much memory, it is refused before a pixel is decoded.

The decoding and the processing then happen in worker processes, apart from the engine that holds the database. Each
worker gets a private folder and watches its own time and memory, and ends itself when it passes a limit. A file that
crashes or hangs a decoder fails that image, and the rest of the batch goes on.

Workers also run with fewer rights, through Node's permission model. Their code can read only the paths it was given,
write only in the private folder, and start no other program. It is important to know where that ends:

- The rules bind the JavaScript in a worker. The image decoders and the model runtime are native libraries, and those
  run with the access of your user account. The operating system does not confine them.
- The worker that runs the processing steps needs threads and the database module, and both are known ways around the
  rules. The other workers have them switched off.
- The permission model does not block a worker from the network. No code in the app makes such a connection, but that is
  not the same as a barrier.
- The window shows pictures with Chromium's own decoders, not in these workers.

So the workers contain crashes, hangs and runaway memory. They are not a wall against an exploited decoder. The defense
against that is keeping the decoders current, and
[the release checklist](reference/operations.md#releasing-check-the-native-decoders) goes through each one. The exact
permissions, with their gaps, are at the top of [`profiles.ts`](../engine/packages/procs/src/profiles.ts).

## Originals and variants

Importing copies a file into the library, and no step ever writes to that copy. A job reads the original and saves its
result as a new variant. The app has no "save over", so there is no editing session to lose and no quality lost by
saving a JPEG repeatedly.

Variants are encoded from pixels alone. The source's EXIF, GPS and XMP are left out by design, because most outputs are
meant to be published. The original in the library keeps its metadata.

## A fixed order of steps

The options you set decide which steps run. They don't decide the order, which is always the same: geometry, crop, size,
canvas, tone, color, noise and sharpness, lens, scan repair, watermark, finishing effects, and format conversion last.
Two people who choose the same options therefore run the same pipeline, and a preset means the same thing in every job.
The cost is that you can't, for example, sharpen before you resize. [The step table](reference/processing.md#step-order)
has every step in order.

## The record

When you start a job, the engine copies all of its options into the job. Changing or deleting the preset afterward has
no effect on that copy.

As each step runs, a history row stores its name, its duration, whether it succeeded and the parameters it reports. That
includes decisions the engine made without asking: a conversion from CMYK, a 16-bit source reduced to 8 bits, a photo
turned upright, the JPEG quality that met a size target, the processor or accelerator an enlargement was started on.

Fallbacks get the same treatment. If Real-ESRGAN can't run, the picture is enlarged with Lanczos, and the row says which
method was used and why. A lower-quality result that looks like the real one would be worse than an error.

## Color

Most images on the web are sRGB and carry no profile, so that is the default. A source with another profile is
converted, which means a file can't end up tagged one way and encoded another.

A job can instead work in Display P3 or Adobe RGB from start to finish. The source is converted once, when it is
decoded. The steps work on 8 bits per channel, so in a wider space each step between two colors is a little coarser.
[Wide-gamut output](reference/processing.md#wide-gamut-output-color_profile) covers the trade-offs.

## Enlarging with a model

Real-ESRGAN runs on ONNX Runtime. An image is cut into 128-pixel tiles that overlap by 10 pixels, each tile is enlarged
4 times, and the tiles are joined. For 2x and 3x, that result is reduced. Working in tiles keeps memory within bounds
and gives the app a place to report progress and to stop when you cancel.

The time differs widely between a laptop processor and a recent GPU, so the app doesn't guess. It runs the model on two
test tiles on your computer and works out the estimate from that.
[The upscaler's reference](reference/engine-upscale.md) has the measurements, including one kind of tile that DirectML
never finished and how the app avoids it.

## The AI-detection score

The score is a weighted mean of ten measurements, such as how even the noise is and whether the frequency spectrum looks
like a camera's. There is no trained classifier behind it. We show each test and its weight because a single number
would look more certain than it is. It can't prove that a picture was generated, or that it wasn't.
[The reference](reference/processing.md#ai-detection-score) lists the weights.

## How we check it

Three kinds of test cover the processing:

- **Recorded behavior.** [`engine/conformance/`](../engine/conformance) holds recorded API exchanges and reference
  results. The engine is replayed against them, and each image comparison has a stated tolerance. An accepted difference
  has to be written down with its reason.
- **A coverage floor.** Every package of the engine must have at least 95% of its lines run by tests, package by
  package, so a well-tested one can't make up for a neglected one.
- **Proofs.** [A separate suite](../e2e/proofs/README.md) sends public images, from recompressed social media files to
  45-megapixel photographs, through real jobs. It works out the expected size with its own arithmetic, reads the output
  files' bytes for leftover metadata, and compares pictures with its own measurements. It does decode with sharp, the
  library the engine uses, so it checks what the app does with sharp and not sharp itself.

[Testing](reference/testing.md) describes every suite and how to run it.
