# Contributing to A1SI ImagePrep Community

Thank you for helping. A1SI ImagePrep Community is open source under the Apache License 2.0, and so is what you contribute.

All of it is open to contributions: the processing engine, the library, the interface, the desktop shell, packaging, tests
and documentation. For anything larger than a fix, open an issue first and say what you have in mind, so that nobody works
on something that does not fit. [`GOVERNANCE.md`](GOVERNANCE.md) says who decides.

## Your first change

1. **Pick something.** A bug you ran into is the best start. Otherwise look for issues labeled
   [`good first issue`](https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community/labels/good%20first%20issue), or ask in
   [Discussions](https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community/discussions).
2. **Fork the repository**, clone your fork and make a branch.
3. **Build and run the app** ([below](#build-and-run-it)).
4. **Make the change, with a test.** Run the narrow target for what you touched while you work.
5. **Run `make ci`**, commit with `git commit -s`, push to your fork and open a pull request.

## Build and run it

You need macOS (arm64) or Linux (x64) with:

- Git, `make`, `openssl` and `curl`
- [Node 24.24.0](https://nodejs.org/en/download), the one version the project uses. It is in `.node-version`, which version
  managers such as fnm and nodenv read
- [`uv`](https://docs.astral.sh/uv/), which runs the scripts tests: `make ci` needs it, the app does not

On Windows 11, keep the checkout in WSL and run the app from a copy on the Windows side:
[`docs/reference/windows-mirror.md`](docs/reference/windows-mirror.md).

```bash
make setup         # first time, and after a pull that changes a lockfile
make desktop-dev   # run the desktop application with hot reload
```

`make setup` downloads the packages, that same Node and the upscaling model into the checkout, about 1.7 GB on disk. It
installs nothing on your system. Every `make` target runs on the checkout's own copy of Node, as every check on GitHub runs
on that version. If you call `npm` or `npx` yourself, it stops with `EBADDEVENGINES` on any other one. `make desktop-dev` keeps its library in `.dev/`, away from any other copy of the app.

## Find your way around

| To change | Look in |
| --------- | ------- |
| what happens to an image | `engine/packages/pixels`, `cv`, `upscale`, `scoring`; the jobs that run them are in `jobs` and `tasks` |
| the library, folders, tags, backups | `engine/packages/library-api`, `db`, `storage` |
| a screen | `frontend/src/pages` and `frontend/src/components` |
| windows, menus, packaging | `desktop/src`, `desktop/build` |
| a workflow or a script | `.github/workflows`, `scripts` |

[`docs/how-it-works.md`](docs/how-it-works.md) is the short tour and
[`docs/reference/architecture.md`](docs/reference/architecture.md) the full one. The reference documents in
[`docs/`](docs/README.md) describe each part.

## Test it

```bash
make ci            # engine (graph, lint, format, typecheck, tests), frontend, shell, scripts tests, SPDX headers, spelling
```

It takes about 5 minutes on a 12-core Apple silicon Mac. Narrower targets: `make test` (the engine's tests, with a 95%
line-coverage floor per package), `make test-frontend`, `make lint-frontend`, `make desktop-check`, `make test-scripts`,
`make test-e2e-report` (the Playwright suite on a native stack it starts itself). Run `make help` for the list. Run
`make ci` before you push, and the end-to-end suite when you change sign-in, import or processing.
[`docs/reference/testing.md`](docs/reference/testing.md) explains each suite and the rules for new tests.

## Sign your work: the Developer Certificate of Origin

There is **no CLA**. You keep the copyright in what you write, and you license it to everyone under the project's
license (Apache-2.0, section 5: contributions are under the terms of the license). Instead of a contract, every commit
carries a sign-off that says you have the right to submit it:

```bash
git commit -s -m "engine: describe the change"
```

`-s` adds `Signed-off-by: Your Name <you@example.com>` using your git name and email, and that line means you agree to
the Developer Certificate of Origin 1.1:

> By making a contribution to this project, I certify that:
>
> (a) The contribution was created in whole or in part by me and I have the right to submit it under the open source
> license indicated in the file; or
>
> (b) The contribution is based upon previous work that, to the best of my knowledge, is covered under an appropriate
> open source license and I have the right under that license to submit that work with modifications, whether created in
> whole or in part by me, under the same open source license (unless I am permitted to submit under a different license),
> as indicated in the file; or
>
> (c) The contribution was provided directly to me by some other person who certified (a), (b) or (c) and I have not
> modified it.
>
> (d) I understand and agree that this project and the contribution are public and that a record of the contribution
> (including all personal information I submit with it, including my sign-off) is maintained indefinitely and may be
> redistributed consistent with this project or the open source license(s) involved.

A pull request whose commits are not all signed off cannot be merged. Forgot one? `git commit --amend -s`, or
`git rebase --signoff main` for several, then force-push your branch. The address in the sign-off is the one the commit
is made with. Submit only what you have the right to submit, whoever or whatever wrote it.

## Style and rules

- **TypeScript everywhere in the application.** No Python in anything the application ships or runs (build and test
  tooling may use it). Prettier and ESLint are enforced (`make format`).
- **Tests come with the change**, and coverage stays above the floor. A bug fix starts with a test that fails.
- **Keep the boundary.** In the app the engine has no network port (a private socket; only the development launcher
  listens, on `127.0.0.1`), every request carries the launch token, and files from the internet are hostile: do not
  weaken `engine/packages/library-api/src/safety.ts`, the resource limits or the separate worker processes. The
  operating system does not confine those: an exploit in a native image decoder runs with the user's access
  ([`SECURITY.md`](SECURITY.md)), so every check before a decode counts. The interface has no Node access.
- **No network calls**, and no analytics or telemetry. User content never leaves the machine.
- **No secrets** in files, logs, tests or commit messages.
- **The theme is the platform's own.** Colors live in `frontend/src/theme/`, never as a hex literal in a component.
- **U.S. English** in every document, comment, name in code, commit message and text the app shows (`color`, `license`,
  `canceled`). `make spelling-check` (part of `make ci`) finds the common British spellings. A library's own name keeps its
  spelling: list it in `scripts/spelling.mjs`.
- **SPDX headers.** Every source file starts with the SPDX header; `make spdx` adds it to a new file and
  `make spdx-check` (part of `make ci`) fails without it. Do not add a copyright line of your own: your copyright stays
  yours under the DCO and the license, and the contributor line records authorship in git. A picture, font or other file
  from somewhere else needs its source and license in `REUSE.toml`.
- **Code that follows another project** names it: add that project's copyright lines and license to the file's header, as
  [`hough.ts`](engine/packages/cv/src/hough.ts) does, and list the file in `engine/notices/components.json`. Its license has
  to allow use under Apache-2.0; ask first if you are not sure.
- **Documentation describes the current state:** change the matching reference document in the same pull request,
  and add a line to [`CHANGELOG.md`](CHANGELOG.md) when people who use the app will notice.
- **Small, focused pull requests** with a clear description; one logical change per commit. Commit subject: the area, a
  colon, what changed (`engine: refuse a zero-width crop`).

## How a pull request is reviewed

- **The checks run on GitHub.** They are most of `make ci`, on Linux, plus the sign-off, a scan for secrets and a look for
  vulnerable packages. If you are new here, they start once a maintainer has looked at the change. All of them have to pass.
- **A maintainer reads it.** Expect questions and requests for changes. Push new commits while the review is going on, so
  it is easy to see what changed; an open conversation has to be resolved before the merge.
- **It is merged with a merge commit.** Your commits land on `main` as you wrote them, with your name and your sign-off, so
  tidy them up at the end (`git rebase -i`, then force-push your branch).

Maintainers do this beside other work, so an answer can take a while. A pull request that is small and tested gets one
soonest.

## Reporting problems

- A bug or a feature idea: [open an issue](https://github.com/A1-Systems-Integrators-Community/A1SI-ImagePrep-Community/issues/new/choose). The
  form asks for the version, your operating system and the steps. Issues are public: don't attach private photos.
- A question: [`SUPPORT.md`](SUPPORT.md).
- **A security problem: do not open an issue**; follow [`SECURITY.md`](SECURITY.md).
- Conduct: see [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

The name and logo are not covered by the code license: see [`TRADEMARK.md`](TRADEMARK.md) before you publish a fork.
