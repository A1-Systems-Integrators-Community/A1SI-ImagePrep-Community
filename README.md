# A1SI ImagePrep

A local desktop application for batch image processing. It runs on your computer: your images, library and settings
never leave it. It is free and open source under the [Apache License 2.0](LICENSE).

It runs on Windows 11 (x64), macOS (arm64) and Linux (x64): an Electron shell around a React interface and a
TypeScript processing engine that runs as a local-only background process, with SQLite and ordinary files for storage.
Sign-in is local to your profile; there is no account to create and no cloud service.

## What it does

| Area       | What you get                                                                                                           |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| Processing | resize, resample, format conversion, crop, platform presets, color profiles, watermark, deskew, thumbnails             |
| Upscaling  | Real-ESRGAN x4, run locally                                                                                            |
| Library    | images, folders, tags, processing history, batches, local sign-in, backups, library export and import                  |
| Quality    | an AI-detection score for each image, with the tests it is made of                                                     |

## Build and run it

You need Node 22 or 24 and `make`. On Windows, build in WSL and test on a mirror; see
[`docs/reference/windows-mirror.md`](docs/reference/windows-mirror.md).

```bash
make setup         # packages, the pinned Node, the upscaling model
make desktop-dev   # the desktop application, with hot reload for the interface
make ci            # every check: engine, frontend, scripts, SPDX headers, spelling
```

`make help` lists the other targets (`make desktop-package` builds an unsigned installer for your OS).

## Repository layout

| Path        | What                                                                                  |
| ----------- | ------------------------------------------------------------------------------------- |
| `engine/`   | the processing engine: Node 24, Fastify, Kysely on `node:sqlite`, sharp, ONNX Runtime |
| `frontend/` | the interface: React 19, Vite, MUI, TypeScript                                        |
| `desktop/`  | the Electron shell, packaging and installers                                          |
| `e2e/`      | the end-to-end and proof suites (Playwright)                                          |
| `scripts/`  | development tooling and its tests                                                     |
| `docs/`     | reference documentation                                                               |

## Contributing, security and the name

- [`CONTRIBUTING.md`](CONTRIBUTING.md): how to build, test and send a change (the Developer Certificate of Origin, no CLA).
- [`SECURITY.md`](SECURITY.md): report a vulnerability privately.
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md): how we work with each other.
- [`TRADEMARK.md`](TRADEMARK.md): "A1SI ImagePrep" and the logo are trademarks; what forks may do with them.
- [`NOTICE`](NOTICE) and `engine/notices/`: the third-party software the application builds on.
