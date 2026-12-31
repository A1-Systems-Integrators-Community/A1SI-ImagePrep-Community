# Operations

## A new workstation

macOS or Linux with `git`, `make`, `openssl`, `curl`, Node 24.24.0 and `uv` (for the scripts tests); then `make setup`. There is no
service to install and no container. Windows is tested on a mirror of a WSL checkout, not developed on:
[`windows-mirror.md`](windows-mirror.md).

- `make setup` is safe to repeat; run it after a pull that changes a lockfile or the pinned Node.
- `.dev/` (launch token, pinned Node, database, library) is per checkout and ignored by git. The app's own data there is
  `a1si-imageprep-community-data`: deleting it starts an empty library and a new account.
- **One Node for everything: the exact version in `.node-version`.** `make node`, which every target that needs it runs first, puts it in
  `.dev/node/` and checks it against `engine/node.lock.json` and nodejs.org's own list. Development, the tests, every workflow and the
  packages use that version. Your own Node only runs the script that fetches it.
  Each `package.json` refuses another version (`devEngines`): `npm` stops with `EBADDEVENGINES`. The engine's confined workers don't
  start on another one either.
- **To move to a new Node 24 release:** `node scripts/fetch-node.mjs --update <version>` rewrites `.node-version`, the lock and the four
  `package.json` files. Change the version in `README.md`, `CONTRIBUTING.md`, `docs/how-it-works.md` and this page by hand, review the
  diff and run `make ci`: `scripts/tests/test_node_version.py` fails when a workflow, a package, a bundle, a script or a document
  names another version. Electron brings a Node of its own for the shell; 45.8.2 has the same 24.24.0.
- On Linux, if Electron stops with "The SUID sandbox helper binary was found, but is not configured correctly", give
  `desktop/node_modules/electron/dist/chrome-sandbox` to root with mode 4755 (again after each reinstall). Never `--no-sandbox`.

## The workflows

Tests run on your machine: `make ci`, and `make test-e2e-report` for a change to sign-in, import or processing.
[`testing.md`](testing.md) has every suite.

On every pull request into `main`; each check is required to merge:

| Workflow | Checks | What it proves |
| -------- | ------ | -------------- |
| `ci-lint` | `Backend Lint`, `E2E Typecheck`, `Sign-off` | the engine's dependency graph, ESLint, Prettier and `tsc`; `tsc` over `e2e/`, every spec loads, a URL off this machine is refused; every commit is signed off by its author (Dependabot's pull requests skip that one, which counts as passed) |
| `ci-backend` | `Backend Tests` | the engine's tests on Linux with the per-package coverage gate (95%) |
| `ci-frontend` | `Frontend Checks` | ESLint, Prettier, `tsc`, Vitest with coverage, the dev server transforms the app |
| `ci-desktop` | `Desktop Checks` | the shell on Linux: ESLint, Prettier, `tsc`, Vitest with coverage, the main-process build |
| `ci-build` | `Engine Build`, `Frontend Build` | the bundled engine starts on a fresh data folder and refuses to start without a handshake and to serve without the launch token, the right Host and Origin; the frontend bundle is whole, has no inline script or launch-token string and renders in headless Chrome |
| `ci-scripts` | `Scripts Tests` | `scripts/tests/` and the SPDX headers |
| `gitleaks` | `Secret Detection` | the commits a change brings hold no secret |
| `dependency-review` | `Dependency Review` | the change adds no package version with a known vulnerability of high or critical severity |

All but `dependency-review` also run on every push to `main`, each push to its end. Merging does not need a branch that is up to date, so
that run is what finds two pull requests that pass apart and fail together.

On a schedule or by hand:

| Workflow | When | What it does |
| -------- | ---- | ------------ |
| `dependency-audit` | weekly | `npm audit --audit-level=high` on the four npm trees |
| `secret-scan` | weekly | every branch at once; findings open an issue that gives their number, never their place |
| `ci-engine` | by hand | the engine's gate on macOS and Windows, the conformance report, the `node:sqlite` gate: before a release, and for a change to processes, files or paths |
| `ci-package` | by hand | the installers, below |

- **No workflow needs a secret**, and nothing deploys. The token can only read, but for the one job that files the secret scan's issue.
- **Every action is pinned to a commit**, with its version in a comment. Dependabot (`.github/dependabot.yml`) updates the pins and the
  npm packages weekly, once a version is a week old; security updates don't wait.
- **No install script runs in the engine's tree** (`npm ci --ignore-scripts`, in the Makefile too): onnxruntime-node's downloads GPU libraries
  on Linux x64, with no checksum, that the engine never loads. `ORT_DISABLE_TELEMETRY` is set wherever ONNX Runtime can start.
- `scripts/tests/test_ci_checks.py` holds all of this: a new check on pull requests has to be in the ruleset, and the other way round.

## The rules on GitHub

`.github/rulesets/` holds the repository's rulesets as GitHub imports them (Settings, Rules, Rulesets, Import a ruleset). A change to a
file does nothing until somebody imports it.

| File | What it holds |
| ---- | ------------- |
| `main-branch.json` | a change to `main` comes through a pull request with its conversations resolved and is merged with a merge commit; no force push, no deletion |
| `required-checks.json` | the checks of the first table |
| `release-tags.json` | a `v*` tag can't be moved or deleted |

- **Merge commits only:** a contributor's commits arrive as they were written, with the author's sign-off and signature. A squash or a rebase
  on GitHub writes new ones.
- **Signed commits are not required.** The rule would apply to every commit of a pull request, and most contributors don't sign theirs. The
  sign-off is what the project needs, and `Sign-off` checks it.
- **No approval is required** while there is one maintainer: nobody can approve their own pull request.

## Packages

`make desktop-package` builds an **unsigned** installer for this OS (DMG for macOS arm64, NSIS for Windows x64, a deb for Linux x64) with
the pinned Node, the engine bundle, sharp and onnxruntime-node for that OS, the models, the third-party notices and the UI inside.
`make desktop-package-check` audits it (`engine/tools/package-audit.mjs`: no Python, source map, key or secret, no forbidden
entitlement, paths short enough, only libraries a minimal Debian has, no development engine), starts its engine, runs JPEG, watermark
and red-eye jobs through the API and checks their pixels, and runs an upscale with the packaged files (`package-smoke.mjs`).
`ci-package.yml` does the same on all three systems, installs each installer as a person would and launches the real app
(`package-launch.mjs`).

- **Who the app is** (its name, its id, the names the systems register it under) is `desktop/build/identity.json` and nothing else: the
  installers (`desktop/electron-builder.cjs`), the shell, the page's titles, the license text (`{{name}}` in `desktop/build/terms.*`) and
  the audit read it there, and a test fails when one of its values is written elsewhere. The data folder, the keychain entry and the
  single-instance lock follow the name, so a fork with an identity of its own runs beside this app. The version is `desktop/package.json`'s.
- **A `.imageprep` file** has one type for every program that reads it (`com.a1si.imageprep.library` on macOS, `application/x-imageprep-library`
  on Linux). Which program opens it when several can is the person's choice in the system's settings.
- On macOS the signing hook reads `IMAGEPREP_SIGN_IDENTITY` and nothing else.
- **Third-party notices** (`engine/tools/notices.mjs`, run by `package-stage.mjs`): `notices/THIRD-PARTY-NOTICES.txt` and Electron's and
  Chromium's files. The stage fails on a bundled library with no license text of its version; after a dependency bump that changes one,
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
| Something known to be used in attacks; the decoding of pictures, colors or fonts; the GPU process; a way out of the sandbox | 7 days, as a release of its own |
| Any other security fix | 30 days, with the next release |

**The major:** Electron supports its newest three and brings one about every eight weeks. Move up before the pinned one leaves, and read
"Breaking changes" first. **Pass, for every bump:** `make desktop-check`, both smoke suites, `make desktop-package-check`.
