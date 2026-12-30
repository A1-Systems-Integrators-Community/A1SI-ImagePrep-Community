# Contributing to A1SI ImagePrep

Thank you for helping. A1SI ImagePrep is open source under the Apache License 2.0, and so is what you contribute.

All of it is open to contributions: the processing engine, the library, the interface, the desktop shell, packaging, tests
and documentation. For anything larger than a fix, open an issue first and say what you have in mind, so that nobody works
on something that does not fit.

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
`git rebase --signoff main` for several, then force-push your branch. Submit only what you have the right to submit, whoever or whatever
wrote it.

## Build and test

You need Node 22 or 24 and `make`; for the scripts tests also [`uv`](https://docs.astral.sh/uv/). Then:

```bash
make setup         # first time, and after a pull that changes a lockfile
make desktop-dev   # run the desktop application with hot reload
make ci            # engine (graph, lint, format, typecheck, tests), frontend, scripts tests, SPDX headers, spelling
```

Narrower targets: `make test` (the engine's tests, with a 95% line-coverage floor per package), `make test-frontend`,
`make lint-frontend`, `make test-scripts`, `make test-e2e-report` (the Playwright suite on a native stack it starts
itself), `make desktop-check`. Run `make help` for the list. Run `make ci` before you push, and the end-to-end
suite when you change sign-in, import or processing.

## Style and rules

- **TypeScript everywhere in the application.** No Python in anything the application ships or runs (build and test
  tooling may use it). Prettier and ESLint are enforced (`make format`).
- **Tests come with the change**, and coverage stays above the floor. A bug fix starts with a test that fails.
- **Keep the boundary.** In the app the engine has no network port (a private socket; only the development launcher listens, on `127.0.0.1`), every request carries the launch token, and files from
  the internet are hostile: do not weaken `engine/packages/library-api/src/safety.ts`, the resource limits or the
  contained worker processes. The interface has no Node access.
- **No network calls**, and no analytics or telemetry. User content never leaves the machine.
- **No secrets** in files, logs, tests or commit messages.
- **The theme is the platform's own.** Colors live in `frontend/src/theme/`, never as a hex literal in a component.
- **U.S. English** in every document, comment, name in code, commit message and text the app shows (`color`, `license`,
  `canceled`). `make spelling-check` (part of `make ci`) finds the common British spellings. A library's own name keeps its
  spelling: list it in `scripts/spelling.mjs`.
- **SPDX headers.** Every source file starts with the three-line SPDX header; `make spdx` adds it to a new file and
  `make spdx-check` (part of `make ci`) fails without it. Do not add a copyright line of your own: your copyright stays
  yours under the DCO and the license, and the contributor line records authorship in git.
- **Documentation describes the current state:** change the matching reference document in the same pull request.
- Small, focused pull requests with a clear description; one logical change per commit. Commit subject: the area, a
  colon, what changed (`engine: refuse a zero-width crop`).

## Reporting problems

- A bug or a feature idea: open an issue with the version, your operating system and steps to reproduce.
- **A security problem: do not open an issue**; follow [`SECURITY.md`](SECURITY.md).
- Conduct: see [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

The name and logo are not covered by the code license: see [`TRADEMARK.md`](TRADEMARK.md) before you publish a fork.
