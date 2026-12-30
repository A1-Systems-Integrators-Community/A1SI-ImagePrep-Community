# A1SI ImagePrep Community documentation

New here? Start with the project's [`README.md`](../README.md).

## About the app

- [`features.md`](features.md): everything the app does, grouped by task, with its formats and limits.
- [`how-it-works.md`](how-it-works.md): the design decisions and the reasons for them.
- [`ROADMAP.md`](../ROADMAP.md): what is planned for 2027. None of it is in the app yet.

## Reference

These describe the application as it is today.

- [`reference/processing.md`](reference/processing.md): the processing steps and their order, every option and its
  limits, output, upscaling and the AI-detection score.
- [`reference/architecture.md`](reference/architecture.md): components, packages and data, how a request and a
  processing job flow.
- [`reference/engine-cv.md`](reference/engine-cv.md) and [`reference/engine-upscale.md`](reference/engine-upscale.md):
  the computer-vision steps and the Real-ESRGAN upscaler, with their numbers and how they were measured.
- [`reference/testing.md`](reference/testing.md): the test suites, the gates, fixtures and the rules for new tests.
- [`reference/operations.md`](reference/operations.md): a new workstation, the CI workflows, packaging and the
  third-party notices.
- [`reference/environment-variables.md`](reference/environment-variables.md): the variables the code reads.
- [`reference/windows-mirror.md`](reference/windows-mirror.md): testing on Windows from a mirror of a WSL checkout.

The engine's own notes are in [`engine/README.md`](../engine/README.md), and the proof suite's in
[`e2e/proofs/README.md`](../e2e/proofs/README.md). To send a change, read [`CONTRIBUTING.md`](../CONTRIBUTING.md).
