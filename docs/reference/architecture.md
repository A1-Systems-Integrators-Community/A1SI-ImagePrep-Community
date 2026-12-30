# Architecture

What the system is today. When this page and the code disagree, the code wins.

## Components

```
Desktop shell (Electron main starts the engine and adds the launch token)
   └─ window: React SPA ──the shell, a private socket──► engine (Node sidecar: Fastify) ──► SQLite and the library's files
                                                └─ task queue ──► worker processes: sharp, ONNX Runtime
```

The sidecar is the pinned Node running the engine bundle; it listens on a private socket (a named pipe on Windows; no network port), and the shell
hands it this launch's tokens and the profile's secrets on stdin. In development the same sidecar runs from the
checkout and the UI is the Vite server on `127.0.0.1:3005` (`make desktop-dev`).

## The engine's packages

`engine/` is one npm workspace; `engine/graph.json` is its dependency graph, which `make engine-check` holds the packages to.

| Packages | Own |
| -------- | --- |
| `contract`, `db` | The API's schema and error table; SQLite through Kysely on `node:sqlite`, the migrations |
| `http`, `auth` | The server and the launch gate; the local account, sessions, organizations |
| `storage`, `library-api` | The library's files and backups; images, folders, tags, imports, downloads, the signed file proxy, import and export |
| `jobs`, `jobs-api`, `tasks` | The task queue; batches, presets and jobs routes; the task bodies |
| `pixels`, `cv`, `scoring`, `exif` | The pipeline's steps, the OpenCV-derived ones, the AI-detection score, EXIF |
| `modules` | What a module offers the host (below) |
| `upscale`, `procs` | Real-ESRGAN (ONNX); the contained worker processes |
| `sidecar`, `testkit` | The entry point and composition; the conformance harness (development only) |

**Modules.** A module is a package in a folder of its own beside `packages/` whose manifest says what it is a part of
(`engine/tools/modules.mjs`). It is compiled in when it is on disk; nothing is loaded at run time, and `packages/` imports none.
The page and the shell are connected the same way (`frontend/src/modules/`, `desktop/src/modules.ts`).

## Data

- An `Image` has one original and any number of `OutputImage` variants. `ProcessingHistory` records every step that
  produced a variant, with its parameters, so any output can be traced back. Its import thumbnails are
  `OutputImage` rows too, marked `kind` thumbnail; the variants list, the comparison and the ZIP downloads show only
  variants, and the grid shows the thumbnails (`thumbnail_url`, `thumbnails`).
- A variant downloads as `<image>_<label>_<width>x<height>.<format>`, the same name in the variants, batch and job
  ZIPs and in the file proxy's header (`library-api/src/download-names.ts`); the platform bundle names it
  `<image>_<platform>_<preset>.<format>`. No ZIP holds two entries with one name: a repeat is `... (2)`.
- A `ProcessingPreset` is an option set: organization-owned, or a read-only system preset. A job freezes its options
  into `options_snapshot` when it is created.
- Every row of tenant data belongs to an `Organization`. Storage keys are prefixed by organization id.
- Deleting an image is a soft delete with a timestamp; a daily task purges the rows and their files 30 days
  later. Until then it can be restored ("Recently deleted").

## A request

1. The shell adds the launch token; the engine refuses anything without it, or with another `Host` or `Origin`
   (`engine/packages/http/src/launch.ts`).
2. The SPA signs in to the local account and sends `Authorization: Bearer <session token>` and `X-Organization-Id`.
3. The route's guards look the session up and resolve the active organization; every query filters on it, and every id
   in a request body is validated against it.
4. Image bytes come through the API's file proxy on links signed per user and launch (`?sig=`), valid about an hour.
   Files go in by path (`POST /images/import/`, for the shell's main process only: images up to 50 MB), and downloads are streamed to disk by the shell, which gives navigations no token.

## A processing job

1. `POST /api/v1/jobs/` validates the images against the organization, freezes the options and queues
   `process_batch`.
2. `process_batch` queues one `process_single_image` per image as a group, and `batch_complete` sets the final status.
3. Each image is staged into a worker process's own folder, run through the pipeline (an ordered chain of steps;
   format conversion last), written as an `OutputImage`, scored and recorded step by step in `ProcessingHistory`.
4. The SPA polls job status.

An import separately queues thumbnails (96, 200, 400 px) and scoring. The steps, their order and every option are in
[`processing.md`](processing.md).

## Frontend

React 19, MUI 9, Zustand stores (one per domain, none persisted), React Hook Form + Zod, and one axios client that
adds the session token and the organization header. Pages: Images (where the app opens), Batches, Batch detail and
Image view, with Settings as a dialog (`frontend/src/App.tsx`).

## Delivery

- Changes come in as pull requests; tests run locally (`make ci`), and nothing deploys.
- `make desktop-package` builds an unsigned DMG, NSIS installer or .deb for this OS, with the pinned Node, the engine, the models and
  the notices inside. [`operations.md`](operations.md) says what checks it.
