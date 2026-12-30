# The Windows mirror

Development is in WSL (Debian); Windows is tested natively beside it. The WSL checkout is the source of truth and the
only copy with `.git`. `C:\Dev\A1SI-ImagePrep-Community` is a **mirror**: no `.git`, local edits overwritten on every sync. Read
commits in WSL. Mac and Linux keep the Makefile; on Windows `scripts\windows\imageprep.cmd` takes the same target names.

| Path | What it is |
| ---- | ---------- |
| `~/Dev/A1SI-ImagePrep-Community` (WSL) | Source of truth. Commit from here. |
| `C:\Dev\A1SI-ImagePrep-Community` | The mirror, made by `scripts/sync-to-windows.sh`. Has its own `node_modules`, `.dev\` (pinned Node, launch token, data), `models\`, build outputs. |

What the sync never copies or deletes: `.git`, `.dev` and every other hidden folder at the root but `.github`, `.cache`, `models`, `node_modules`,
every `dist`, `coverage`, `.vitest` and `.vite` folder (TypeScript project references read `engine/packages/*/dist`),
`desktop/{dist-smoke,engine-stage,release}`, the E2E reports, `test-results`, Python caches and
`*.tsbuildinfo`. `desktop/build/` is tracked and is copied.

## Every day

```bash
# WSL: mirror the source (about 10 s after the first run; add --dry-run to preview)
scripts/sync-to-windows.sh
```

```bat
:: Windows (Terminal or cmd), in C:\Dev\A1SI-ImagePrep-Community
scripts\windows\imageprep.cmd desktop-dev        :: the app, hot reload for the UI
scripts\windows\imageprep.cmd desktop-check      :: shell lint, format, typecheck, tests
scripts\windows\imageprep.cmd test               :: engine tests with the coverage gate
scripts\windows\imageprep.cmd test-e2e           :: Playwright; SPEC as arguments: ... test-e2e smoke.spec.ts
scripts\windows\imageprep.cmd desktop-package    :: unsigned NSIS installer in desktop\release\
scripts\windows\imageprep.cmd help               :: every target
```

Run `setup` after a pull that changes a lockfile or the pinned Node; it is safe to repeat.
Targets that need the pinned Node, model, built engine or token make them first, as the Makefile does.
Not on Windows: `test-scripts` (it drives `make` and bash): run it in WSL.

## A new workstation

Windows 11 x64 with WSL2 and a Debian (or Ubuntu) distro; the repository cloned in WSL. Nothing here needs a Visual Studio
install, Rust or Python on the Windows side.

1. **WSL, once**: `sudo apt install rsync`. Node 22 or 24 in WSL comes with the Mac and Linux setup ([`operations.md`](operations.md)).
2. **WSL**: `scripts/sync-to-windows.sh`.
3. **Windows, once**: `C:\Dev\A1SI-ImagePrep-Community\scripts\windows\install-windows-prereqs.cmd` (accept the UAC prompts;
   `-CheckOnly` reports) installs Git, Node.js 24 and uv with winget (Node 22 or 24 only: from Node 25 the engine's worker processes crash
   under the permission model, so `winget`'s "LTS" package, which is newer, is wrong). Open a new terminal afterward.
   *By hand:* Git <https://git-scm.com>, Node.js 24 (or 22) <https://nodejs.org>, `tar.exe` (in Windows 10+), uv
   <https://docs.astral.sh/uv/> (optional).
4. **Windows**: `scripts\windows\imageprep.cmd setup` (npm packages, the pinned Node into `.dev\node`, the upscale
   model, the dev launch token with a user-only ACL). `imageprep.cmd doctor` reports what is in place.
5. **Check**: `imageprep.cmd desktop-check`, then `imageprep.cmd desktop-dev`.

No WSL yet on the Windows side's first sync? From Windows, `scripts\windows\sync-mirror.cmd -Source
\\wsl.localhost\Debian\home\<user>\Dev\A1SI-ImagePrep-Community` mirrors with robocopy (no rsync).
To use a different drive or folder: `A1SI_WIN_DST=/mnt/d/Dev/A1SI-ImagePrep-Community scripts/sync-to-windows.sh`.

## Notes and known gaps

- The Windows scripts are plain ASCII with CRLF line endings (`.gitattributes`; the sync repairs them) because Windows
  PowerShell 5.1 and `cmd.exe` misparse LF-only files. Everything else stays LF, so the recorded hashes hold.
- Never run the mirror from `\\wsl.localhost\...`: `imageprep.ps1` refuses, since npm over the 9P share is very slow and
  `node_modules` would be Linux's.
- The launch token file is protected with `icacls` (the NTFS counterpart of mode 0600).
- `desktop-package` may stop extracting electron-builder's `winCodeSign` cache with "Cannot create symbolic link": turn on
  Windows Developer Mode (Settings, System, For developers) and run it again.
- `imageprep.cmd` puts the pinned Node (`.dev\node`) first on PATH once `setup` has fetched it: a test asserts the engine
  runs on the pinned Node, and Node 25 or newer breaks the workers. `engine-vitest <files>` runs part of the engine's
  tests without the coverage gate; `exec <command>` runs anything in the mirror with that PATH.
- **Measured on Windows 11 (2026-12-29, Node 24.24 pinned, 8 threads, beside other work):** the engine's tests take 15 to 45 minutes with two test files at once,
  by what else the computer does. What does not run there is listed with its reason in the tests' `not-run.json` (`testing.md`, "What a computer gives a test run").
- About twenty tests make a link to a file: in a terminal without administrator rights they need Developer Mode.
- **The proof suite on Windows** (`e2e/proofs/README.md`): `scripts\windows\imageprep.cmd proofs-library` fetches the public
  library into the mirror (hours, once), or `scripts/sync-to-windows.sh --library` in WSL copies the WSL library (adds and updates
  only; never deletes). Then `set PROFILE=quick` and `imageprep.cmd test-proofs`. The library and the runs are never part of the sync.
- This mirror is how Windows gets tested.
