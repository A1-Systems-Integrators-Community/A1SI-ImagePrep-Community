# A1SI ImagePrep documentation

The reference documents describe the application as it is today.

- [`reference/architecture.md`](reference/architecture.md): components, packages and data, how a request and a
  processing job flow.
- [`reference/processing.md`](reference/processing.md): the processing steps and their order, every option and its
  limits, output, upscaling and the AI-detection score.
- [`reference/engine-cv.md`](reference/engine-cv.md) and [`reference/engine-upscale.md`](reference/engine-upscale.md):
  the computer-vision steps and the Real-ESRGAN upscaler, with their numbers and how they were measured.
- [`reference/environment-variables.md`](reference/environment-variables.md): the variables the code reads.
- [`reference/testing.md`](reference/testing.md): the test suites, the gates, fixtures and the rules for new tests.
- [`reference/operations.md`](reference/operations.md): a new workstation, the CI workflows, packaging and the
  third-party notices.
- [`reference/windows-mirror.md`](reference/windows-mirror.md): testing on Windows from a mirror of a WSL checkout.

Start with the root [`README.md`](../README.md) and [`CONTRIBUTING.md`](../CONTRIBUTING.md); the engine's own notes
are in [`engine/README.md`](../engine/README.md).
