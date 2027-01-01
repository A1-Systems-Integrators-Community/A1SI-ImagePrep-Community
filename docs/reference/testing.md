# Testing

What is tested, where each suite runs, the gates, and the rules for new tests.

## The suites and where they run

| Suite | Run it | On GitHub |
| ----- | ------ | -- |
| Engine (Vitest, `engine/packages/*/test/`, `engine/test/` and `engine/conformance/test/`): unit and HTTP tests on a temporary data folder, goldens, the recorded traces. | `make engine-test`; `make engine-check` adds the graph, lint, format and typecheck | `Backend Tests` (Linux); `CI Engine` (macOS, Windows) |
| Conformance: the traces against the built sidecar, the error codes, the contract fuzz, goldens step by step | `make engine-conformance` (`ENGINE=stub` proves the harness) | `CI Engine`'s report job |
| Frontend (Vitest, `jsdom`; co-located `__tests__/`) | `make test-frontend`, `make lint-frontend` | `Frontend Checks` |
| Desktop shell (Vitest, `desktop/test/unit/`) | `make desktop-check`; by hand `npm --prefix desktop run smoke` and `smoke:engine` (the real engine and UI) | `Desktop Checks` |
| The installable packages (audit, install, start, jobs) | `make desktop-package` then `make desktop-package-check` | `CI Package` on three OSes |
| Scripts (pytest, `scripts/tests/`): the shell scripts, the Makefile, the SPDX header codemod (`test_spdx.py`) and the spelling check (`test_spelling.py`) | `make test-scripts` | `Scripts Tests` |
| SPDX headers: every source file starts with the SPDX lines (`scripts/lib/spdx-header.mjs`), which also name the holders of code it follows | `make spdx-check` (`make spdx` writes them); part of `make ci` | `Scripts Tests` |
| U.S. English: none of the British spellings `scripts/spelling.mjs` knows in our files and their names (third-party texts apart) | `make spelling-check`; part of `make ci` | `Scripts Tests` runs it on the tree |
| API check (Playwright, `e2e/engine/*.check.ts`, no browser) against the sidecar or the stub | `make test-e2e-engine ENGINE=ts\|stub` | none |
| Proofs (Playwright without a browser, `e2e/proofs/*.proof.ts`): public images, social-media to professional quality, in every format, through batches and jobs on the real engine, measured by tools outside the app; the report is the evidence (`e2e/proofs/README.md`) | `make proofs-library` once, then `make test-proofs PROFILE=quick\|standard\|full` | none (the library is large and not in git) |
| E2E (Playwright, Chromium; one spec per product surface) | `make test-e2e-report` (it starts its own native stack: `e2e/stack/start.mjs`) | `E2E Typecheck` only: the suite runs on your machine |

- Everything runs natively. **`make ci`** runs the engine, frontend, shell and scripts gates and the E2E typecheck (`tsc` only); not the E2E suite, the proofs, the conformance report, the API check, the package check.
- **Coverage floors:** engine 95% lines per package (`engine/tools/coverage-gate.mjs`); frontend statements 90, branches 84, functions 90, lines 92
  (`frontend/vite.config.ts`, with `--coverage`); shell 90/85/90/90 (`desktop/vitest.config.mjs`). Raise them when
  coverage rises; never lower one.
- Before pushing an `e2e/` change: `e2e/node_modules/.bin/tsc --noEmit -p e2e/tsconfig.json`,
  `npm --prefix e2e test -- --list`, then the specs you touched.
- What the workflows check beyond the suites is in [`operations.md`](operations.md), "The workflows".

## Engine conformance

`engine/conformance/` holds the stored golden output: scenarios and their traces, goldens and step vectors.
`testkit` replays them against the engine and compares goldens by tolerance class ("Conformance classes" below); a
difference is allowed only as an `accepted.json` entry with its reason. They are the engine's behavior contract: a change that moves one is a deliberate change to the API or the output, reviewed as such.

`make engine-conformance` also accounts for every error code of the contract (a recorded trace or a named engine test,
`engine/conformance/codes.json`) and runs the contract fuzz: seeded random requests over every operation, which may
produce no 5xx and no refusal outside the API's envelope (`node engine/tools/conformance.mjs fuzz --seed N` runs it
alone).

## Conformance classes

Tolerance classes (8-bit, per channel against the stored golden output), recorded per golden case:

| Class | Rule | Used for |
| ----- | ---- | -------- |
| **X** exact | identical decoded samples | lossless steps, flips, rotations by 90, crops, canvas, names |
| **P** pixel-close | mean at most 0.5, max at most 3, SSIM at least 0.999 | resize down, color conversion, compositing, adjustments |
| **V** visual | SSIM at least 0.98, mean at most 2.0 | sharpen, denoise, lens, scan, enlargement, CLAHE |
| **S** statistical | score within 0.05 and the same verdict band on at least 95% of the corpus | `scoring`, `quality` |
| **R** random | no pixel comparison: seeded determinism within the engine, distribution and range properties, the same history rows | film grain |

An approved difference is a line in `accepted.json` with its reason; a golden's tolerance may not be
loosened any other way (`checkData` fails it).

## Fixtures

**Engine:** `engine/conformance/fixtures/` (committed, small) and each package's `test/fixtures/`. A test whose fixture
is missing fails; none skips. The photographs are public domain (`engine/conformance/fixtures/SOURCES.md`):
`engine/tools/test-photos.mjs` makes them, and `uv run engine/tools/record-references.py` the pictures derived from them and the
reference output, with the public libraries and no engine code (`--check` compares). The gate runs them under v8 coverage, about ten times
slower than a plain run on hot loops: a test near 2 s in a plain run hits its 20 s limit there.

**Frontend:** `src/test-setup.ts`, globals on, test and hook timeouts 20 s.

## What a computer gives a test run

`engine/test/machine.mjs` decides it, for the engine's, the shell's and the page's suites, from the system, the cores and the memory; every run prints it in its first line.

| Parameter | A Mac | Windows | Linux x64, 8 cores | Variable |
| --- | --- | --- | --- | --- |
| Test files at once (the engine's) | 2 | 2 | 4 | `IMAGEPREP_TEST_WORKERS` (1 to 64) |
| How many times longer a time limit is | 1 | 2 | 1 | `IMAGEPREP_TEST_SLOWER` (1 to 20) |
| The tests that need over a gigabyte | yes | yes | yes (no below 6 GB) | `IMAGEPREP_TEST_LARGE` (yes, no) |
| The accelerator the upscale has to find | CoreML | DirectML | none | `IMAGEPREP_TEST_ACCELERATOR` (coreml, dml, none) |

- **A time limit in a test is `limit(60_000)`** when all it does is guard against a hang. A limit the test expects to be reached, a pair of limits that belong together, and
  one of the app's own are plain numbers: an app's limit that is too short on a computer is a finding.
- **None of it can change what counts as a pass.** `machine.test.ts` holds that nothing the app runs and nothing that holds a tolerance reads it, that no test compares a result
  with one of the figures (but for the accelerator that has to be there), and, with real runs under the smallest and the largest figures, that a wrong result fails under all of them.
- **A test that does not run is listed** in the `not-run.json` of its folder: the file, the test's full name, where (`win32`, `darwin`, `linux`, `posix`, `root`, `small`) and why.
  Each run prints how many did not run and why, and fails when they are not exactly the ones listed. Never return early from a test instead: that is a pass that ran nothing.
  A run by name (`-t`) isn't compared.
- On Windows about twenty tests make a link to a file, which takes an administrator's session (SSH gives one) or Developer Mode.

**E2E** (`e2e/fixtures/`): committed images (JPEG with EXIF and GPS, a portrait, a landscape PNG, a 2000x1500 JPEG,
WebP, a 1000x1000 square) and three bad files (a corrupt JPEG, a zero-byte PNG, a `.txt`). `test-image.png` (100x100 red) is generated by global setup and
gitignored. Global setup fails, naming the file, if any fixture is missing. `FIXTURES` in `helpers/test-image.ts`
names them for the specs.

## The E2E account

The suite runs on a data folder of its own (`$E2E_RUN_DIR/data`), so a developer's library is never touched; its stack has one local account:

1. **Global setup** (`e2e/global-setup.ts`) waits for the frontend and `/health/` (with the launch token), resets the
   account through the engine's development route (`helpers/reset-account.mjs`), and makes an account without a password named
   "E2E Test".
2. **Each spec** starts with `resetUserData()` (`helpers/data.ts`), which deletes batches, images, folders and tags
   over REST and throws if a delete fails. Deleted images are soft-deleted until the retention purge.
3. **Each page signs in silently**; no browser state is saved. `auth.spec.ts` resets the account for its password
   flows and puts the open one back in `afterAll`.

**The launch token** comes from `.dev/launch-token` and is added by `helpers/fixtures.ts` to the stack's API requests
on this machine only. No trace is recorded (it would hold the token): `--trace on` is refused, and specs never pass the
token to `route.fetch` or `page.request`, whose failures are recorded with their headers.

## Running E2E and reading the results

```bash
make test-e2e-report                                   # the suite, with prerequisite checks
make test-e2e-report SPEC=smoke.spec.ts                # one spec (or several, space-separated)
make test-e2e-report SPEC="smoke.spec.ts --headed"     # extra Playwright flags pass through
```

`scripts/run-e2e.sh` checks the project's Node, ports
8013 and 3004 and that `make setup` has run, then runs `make test-e2e` and follows this run's `live.log` (or the make output if
global setup runs past 60 s). When Playwright exits it prints a summary from `results.json` (total,
passed, failed, timed out, interrupted, skipped, flaky, did not run) and exits with Playwright's code. A run with no
tests is a FAIL. It opens nothing (no editor, no browser): open the paths it prints yourself.

Artifacts, all gitignored:

| Path | What |
| ---- | ---- |
| `e2e/test-reports/live.log` | One `PASS`/`FAIL` line per test as it finishes, with the first error line; `tail -f` friendly |
| `e2e/test-reports/report.md` | Rewritten after every test: totals, slowest 10, failures by spec, per-test steps and errors |
| `e2e/test-reports/results.json` | Structured results; the summary reads `totals` (`pending` is "did not run") |
| `e2e/test-reports/playwright-html/` | Playwright's HTML report |
| `e2e/test-reports/history/<start time>/` | The previous runs: the reporter moves the four above here when a run begins |
| `e2e/test-results/` | Per-failure screenshot and screen recording (`retain-on-failure`); cleared at the start of each run |
| `/tmp/imageprep-e2e/run.log` | The full make and Playwright output (`E2E_RUN_LOG` overrides the path) |

Retries are 0 and no trace is recorded (above).

**Triage:** run the spec alone; open its screenshot and recording in `e2e/test-results/<test>/`; rerun with `--headed`.
If the API stopped mid-run, every later spec fails in `resetUserData()`: check it before reading the failures.

## Spec map by product surface

One spec per surface. A test that touches a second surface on the way (BT8 opens an
image from a batch) is listed where its assertion is.

| Surface | Spec | What it asserts |
| ------- | ---- | --------------- |
| Local sign-in and the launch gate | `auth` | setup with and without a password (the recovery code once, confirmed), a reload, lock and unlock, a wrong password, recovery, a session ended elsewhere, auto-lock (Playwright's clock) with input reported, password settings; the API refused without the token (direct `:8013`) and with a foreign Origin or Host, a plain browser told to open the desktop app, no token in a URL, cookie or `localStorage`, nothing on port 8080 |
| Every page renders | `smoke` | each page's `h1` with no console error and no uncaught page error |
| Navigation and layout | `navigation-sidebar` | the app opens on Images, with no page before it; the sidebar links and the active item; Settings; the sidebar's own button; the folder tree and newest batches in the sidebar, and the status bar |
| Unknown routes and ids | `error-handling` | "Image not found", "Batch not found", an unknown path redirects to `/images` |
| Import | `import` | each accepted format with the result dialog's count and the exact library count; three imports on one page; pictures the folder already holds skipped and said so; a corrupt, an empty and a `.txt` file refused, each with its reason, and a good one beside a bad one; a folder whole, with what it left out counted; files and a folder dropped on the window; a closed dialog changes nothing |
| Image library | `image-grid-interactions` | grid/list/icon views, sorting, the icon slider, signed `?sig=` thumbnails, selection, the inspector beside the list, drag to a folder, bulk delete |
| Recently deleted | `recently-deleted` | a deleted image is listed there and comes back |
| Keyboard shortcuts | `keyboard-shortcuts` | Ctrl/Cmd+A, Escape, Delete/Backspace confirmation and Cancel; Delete deleting one checked image (checkbox focused, list view) and a whole selection |
| Search and filters | `filter-search` | search box and the Filters panel: content type, From/To dates, tags (one, either of two), the filters combined, the AI score range against API-computed scores, and Clear Filters, each by the exact filtered count |
| Folders | `folder-management` | create, open (breadcrumb, empty state), rename, duplicate, delete, bulk delete |
| Tags | `tag-management` | create (name, the named swatches, a custom color), add existing, remove, read back after a reload |
| Image detail | `image-detail-features` | viewer, File Information values, EXIF, scoring and the per-test breakdown, Go back, no variants and a 404 variants ZIP before processing |
| Batches | `batches` | create (and Cancel), rename, duplicate, delete, list view (a row whose name is its link), add and remove images, signed thumbnails |
| Processing options, presets, jobs | `processing-lifecycle` | every option section and toggle, preset save/reset/load/delete, a real job to Completed, run history, its variant, cancel; the editor's schema on Crop Ratio: a valid ratio in the job's request and snapshot, run to Completed, and an invalid one's message under the field with no job posted; renaming a run from its card's menu (the field keeps the focus, exactly one PATCH with the new name, the card shows it) |
| Upscale: estimate, progress, cancel | `upscale` | US2 the estimate before the start; US3 a real upscale's stage and Cancel with its confirmation; US4 a small upscale to Completed with no Lanczos note (real model) |
| Platform presets | `platform-presets` | the presets' sizes fill Width/Height; "Custom (start fresh)" clears them; a responsive breakpoint, "Responsive 640w (640w)": a width alone with Fit, never enlarge and WebP 85, a job sent by its `preset_id` (the 800x600 JPEG shrunk to 640x480, the 100 px PNG kept at its size), and an edit after it sending the options inline, `fit_down` included; an edit after "Instagram Profile" keeping its circle crop (the form says it is on; the request, the snapshot, a 300x300 PNG from 300x320 and the run card's line); a job test that fails cancels its job |
| Variants and compare | `image-comparison` | the processed variant, Compare, the draggable divider, the variant pane, the differences panel, switching to a second run's variant, Compare on a card before the page's own variants load (IC8 orders the requests) |
| Downloads | `download-workflows` | the original byte for byte; each ZIP's exact entry list: the variant ZIP only the job's output (`test-photo_Custom (inline)_640x480.webp`), the batch ZIP the original and the output, the platform ZIP the original; a CJK-named image (`写真.jpg`) in a CJK-named batch, whose batch ZIP (the one whose fallback name differs from its `filename*`), original and variants ZIP save under their own names (`filename*`) |
| The app as a whole | `whole-app` | the sidebar's rows, the option form's sections and the drop sheet's words, all of them; an unknown path goes to the library |
| Settings | `settings` | the account's name; the security section without a password and no Lock item; Light/Dark/System |
| Polling and resilience | `realtime` | job progress through polling, no job WebSocket, the session on API calls, a 429 list (its message, and Retry) |

**Stubbed, not end to end:** `realtime` RT1 and RT5, `processing-lifecycle` PL8 (cancel) route the API (`page.route`) to reach states the
running app can't produce on demand. Every other test uses the real API, worker and storage; `image-comparison` IC8
orders the outputs requests made after the first (three on dev with React StrictMode), answering each with
the API's own response (`fetchRoute`). Processing tests run real jobs on the worker and assert that they complete.

## Known gaps

What the tests don't cover yet: the packaged desktop app driven by its window (the shell's smoke tests drive an unpackaged one).

Product behavior the tests pin down as it is:

- **There is no WebSocket;** `realtime` RT2 asserts no job socket opens, and job state comes from polling.

## Rules for new tests

- **No soft skips.** When the UI under test is missing, fail: no `test.skip` on "not found", no
  `if (await x.isVisible().catch(() => false))` around the thing the test is about. `test.skip` is only for a
  documented environment condition, with the reason in its message.
- **No assertions that always pass:** no `>= 0`, no `toBeDefined()` on an array, no `expect(true)`, no `x || true`,
  no `toBeLessThanOrEqual(total)` after a filter. Assert the value the behavior produces (`toHaveCount(1)`,
  `toHaveValue('400')`, the URL).
- **A form gets a valid and an invalid submit.** The valid one asserts the request (`page.waitForRequest`, its body)
  and the API's answer; the invalid one asserts the field's message (`aria-invalid` and its accessible description)
  and that no request went out (record the requests from before the submit). A "nothing was sent" check needs a state
  only the refusal produces before it, or it passes before the app has decided:
  - on a form that checks on submit, `aria-invalid` going from `false` (asserted before the click) to `true`;
  - on a form that checks as you type, the message is there before the click, so it proves nothing: wait for what
    the refusal does, such as the focus coming back to the field (`processing-lifecycle` PL10). Prove that check red
    by breaking the gate that sends, not the schema.

  Choose an invalid value the browser's own checks let through (`type="email"` accepts `name@host` without a dot), or
  the browser stops the submit and the form's schema never runs.
- **A Vitest test ends after the work it started:** CI's Frontend Checks stderr has no "not wrapped in act"
  warning, so a new one is a test that ended while a fetch or a handler it started was still running, and whose
  last state was never checked. Count them per file from
  the log (`gh run view <run id> --log` starts each line with the job, step and timestamp, and writes the color
  codes as literal `^[[…m` text): `gh run view <run id> --log | awk -F'\t' '{print $3}' | sed 's/^[^ ]* //;
  s/\^\[\[[0-9;]*m//g' | awk '/^stderr \| /{f=$3} /not wrapped in act/{c[f]++} END{for (f in c) print c[f], f}'`.
  A local run's log has real escape bytes instead: `sed 's/\x1b\[[0-9;]*m//g'`.
- **Prove a new check by breaking the thing it checks, once,** and say how in the PR.
- **Wait for a state, not a time:** `expect(...).toBeVisible()`, `toHaveCount`, `toHaveURL`, `expect.poll`. Flaky is
  broken: find the race instead of adding a retry or a longer timeout. Once the race is found, a `toPass` that
  repeats an action only to observe a state no element shows is a wait for that state, if its assertion is exact and
  its deadline short.
- **After a dialog closes, wait with `dialogClosed()`** (`frontend/src/__tests__/dialogClosed.ts`) before looking for a
  control of the page. A dialog that is removed while it is still open (`{x && <Dialog open>}`) leaves the page
  `aria-hidden` for a moment, and no role query finds anything in it.
- **Test behavior, not implementation;** one reason to fail per test. Prefer roles and labels
  (`getByRole('button', { name: 'Icon view' })`) over MUI class names.
- **E2E:** one spec per product surface (add to it rather than starting a second); start each spec with
  `resetUserData()`; use the helpers in `e2e/helpers/` (`trackConsoleErrors`, `waitReady`, `goToImages`,
  `importFiles`, `expectLibraryCount`, `createBatch`, `addImagesToBatch`, ...) rather than local copies; say in the
  spec header what it covers and which routes it stubs.
- **A known defect is not a soft check:** `trackConsoleErrors(page, [/exact message/])` may tolerate one console error
  that is filed as an issue, in the one test that meets it; remove it with the fix.
- **No real secrets in fixtures.** The only secret the suite reads is the dev launch token, at run time.
- **Report exactly what ran:** suite, count, pass and fail, and what couldn't run and why.
