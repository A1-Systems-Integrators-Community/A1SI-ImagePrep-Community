# Operations

## A new workstation

macOS or Linux with `git`, `make`, `openssl`, Node 22 or 24 and `uv` (for the scripts tests); then `make setup`. There is no service
to install and no container. Windows is tested on a mirror of a WSL checkout, not developed on:
[`windows-mirror.md`](windows-mirror.md).

- `make setup` is safe to repeat; run it after a pull that changes a lockfile or the pinned Node.
- `.dev/` (launch token, pinned Node, database, library) is per checkout and ignored by git. Deleting `.dev/engine-data` starts an
  empty library and a new account.
- **The engine runs on the pinned Node** (`engine/.node-version`, fetched to `.dev/node/` and checked against
  `engine/node.lock.json`); on another one its confined workers refuse to start.
- On Linux, if Electron stops with "The SUID sandbox helper binary was found, but is not configured correctly", give
  `desktop/node_modules/electron/dist/chrome-sandbox` to root with mode 4755 (again after each reinstall). Never `--no-sandbox`.

## The workflows

Tests run on your machine: `make ci`, and `make test-e2e-report` for a change to sign-in, import or processing.
[`testing.md`](testing.md) has every suite.

| Workflow | Checks | What it proves |
| -------- | ------ | -------------- |
| `ci-lint` | `Backend Lint`, `E2E Typecheck` | the engine's dependency graph, ESLint, Prettier and `tsc`; `tsc` over `e2e/`, every spec loads, a URL off this machine is refused |
| `ci-backend` | `Backend Tests` | the engine's tests on Linux with the per-package coverage gate (95%) |
| `ci-frontend` | `Frontend Checks` | ESLint, Prettier, `tsc`, Vitest with coverage, the dev server transforms the app |
| `ci-build` | `Engine Build`, `Frontend Build` | the bundled engine starts on a fresh data folder and refuses to start without a handshake and to serve without the launch token, the right Host and Origin; the frontend bundle is whole, has no inline script or launch-token string and renders in headless Chrome |
| `gitleaks` | `Secret Detection` | the commits a change brings hold no secret |
| `ci-scripts` | `Scripts Tests` | `scripts/tests/` |

Also: `secret-scan-nightly` (every branch at once), `dependency-audit` (`npm audit --audit-level=high`), `ci-desktop` (the shell, on
Linux), `ci-engine` (the engine on macOS and Windows) and `ci-package` (the installers, below). No workflow needs a secret, and nothing
deploys. Dependabot watches the npm packages and the workflows' actions (`.github/dependabot.yml`).

## Packages

`make desktop-package` builds an **unsigned** installer for this OS (DMG for macOS arm64, NSIS for Windows x64, a deb for Linux x64) with
the pinned Node, the engine bundle, sharp and onnxruntime-node for that OS, the models, the third-party notices and the UI inside.
`make desktop-package-check` audits it (`engine/tools/package-audit.mjs`: no Python, source map, key or secret, no forbidden
entitlement, paths short enough, only libraries a minimal Debian has, no development engine), starts its engine, runs JPEG, watermark
and red-eye jobs through the API and checks their pixels, and runs an upscale with the packaged files (`package-smoke.mjs`).
`ci-package.yml` does the same on all three systems, installs each installer as a person would and launches the real app
(`package-launch.mjs`).

- On macOS the signing hook reads `IMAGEPREP_SIGN_IDENTITY` and nothing else.
- **Third-party notices** (`engine/tools/notices.mjs`, run by `package-stage.mjs`): `notices/THIRD-PARTY-NOTICES.txt` and Electron's and
  Chromium's files. The stage fails on a bundled library with no licence text of its version; after a dependency bump that changes one,
  `node engine/tools/notices.mjs --update` fetches the texts again (commit them).

## Releasing: check the native decoders

**Before every release,** check each pinned native decoder against its upstream advisories. These parse untrusted files with the user's
access, and Dependabot sees only the npm packages. **Pass:** the release's pull request lists every row below with its pinned version and
"no open advisory that applies", or the bump that fixes it.

| Pin | Pinned in | Advisories |
| --- | --- | --- |
| sharp 0.35.6 | `engine/packages/pixels` and `scoring` `package.json`, the lockfile | <https://github.com/lovell/sharp/security> |
| libvips and its bundled libraries (`@img/sharp-libvips-*` 1.3.5) | `engine/package-lock.json`; each package's `versions.json` is the authority | <https://github.com/libvips/libvips/security>, and each library below |
| ONNX Runtime 1.31.1 (`onnxruntime-node`) | `engine/packages/cv` and `upscale` `package.json` | <https://github.com/microsoft/onnxruntime/security> |

Bundled with libvips 8.18.8 (from `engine/node_modules/@img/sharp-libvips-<os>-<cpu>/versions.json`; read the file again
on each release, for every OS shipped): aom 3.15.3, libarchive 3.8.11, cairo 1.18.6, cgif 0.5.4, libexif 0.6.26, expat
2.11.0, libffi 3.8.2, fontconfig 2.18.4, FreeType 2.15.0, FriBidi 1.0.18, GLib 2.91.0, HarfBuzz 15.2.0, libheif 1.23.7,
highway 1.4.0, libimagequant 2.4.1, Little CMS 2.20, mozjpeg 0826579, Pango 1.58.2, pixman 0.46.4, libpng 1.6.59,
proxy-libintl 0.5, librsvg 2.63.4, libtiff 4.7.2, libultrahdr 2.0.2, libwebp 1.6.0, libxml2 2.15.4, zlib-ng 2.3.3.

The renderer also decodes library images with Chromium's own decoders: the Electron pin (`desktop/package.json`) is
checked against <https://www.electronjs.org/releases/stable>.

### Electron's security releases

Dependabot's alert on `electron` starts the clock; read the release's notes the same day and see which row it is.

| What it fixes | Out within |
| --- | --- |
| Something known to be used in attacks; the decoding of pictures, colours or fonts; the GPU process; a way out of the sandbox | 7 days, as a release of its own |
| Any other security fix | 30 days, with the next release |

**The major:** Electron supports its newest three and brings one about every eight weeks. Move up before the pinned one leaves, and read
"Breaking changes" first. **Pass, for every bump:** `make desktop-check`, both smoke suites, `make desktop-package-check`.
