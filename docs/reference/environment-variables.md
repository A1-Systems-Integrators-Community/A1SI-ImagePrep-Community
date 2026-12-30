# Environment variables

What the code reads. Neither development nor a packaged app needs any of them set: the app takes its secrets from the
OS keychain (through the shell) and its launch token from the shell's handshake, and **no environment variable changes
what a packaged app does.** Limits are constants in the engine and task slots are derived from the machine's memory; neither is a setting.

## The engine

| Variable | What it does | Set by |
| -------- | ------------ | ------ |
| `IMAGEPREP_ENV` | `development` lets the development engine (`dist/sidecar-dev.mjs`, never in a package) take `--dev-test-port` (a fixed port, the token from a file); any other value refuses it | `make backend`, the E2E stack, `ci-build.yml` |
| `IMAGEPREP_LAUNCH_TOKEN_FILE` | The development launcher's launch token file; read with `--dev-test-port` only | the same |

## Build, tests and tools

| Variable | What it does |
| -------- | ------------ |
| `VITE_API_PROXY_TARGET` | The Vite dev server's proxy target (unset: none; under `make desktop-dev` the shell answers the page's API calls itself) |
| `IMAGEPREP_UPSCALE_MODEL` | The ONNX model the upscale tests use instead of `models/` |
| `IMAGEPREP_HOSTILE_MUTATE` | Removes a containment layer in the hostile suite, which must then fail |
| `IMAGEPREP_SIGN_IDENTITY` | The macOS signing identity (`make desktop-package`; unset: ad hoc) |
| `FRONTEND_URL`, `BACKEND_URL` | The E2E suite's URLs; this machine only |
| `ENGINE` | `stub` or `ts`: which engine `make test-e2e-engine` checks |
| `IMAGEPREP_REPO_ROOT` | Set by `upscale-model.mjs` for the tool process it starts; not for you to set |
| `E2E_RUN_LOG` | Where `scripts/run-e2e.sh` writes the run's log |
| `PROOF_PROFILE`, `PROFILE` | `quick`, `standard` or `full`: how much of the proof suite runs (`make test-proofs PROFILE=...`; the Windows script reads `PROFILE`) |
| `PROOF_ONLY`, `ONLY` | A regular expression: only the proof scenarios whose id or title match |
| `PROOF_LIBRARY_DIR` | The proof library (default `e2e/proofs/library`, not in git) |
| `PROOF_RUNS_DIR` | Where each proof run's report and outputs go (default `e2e/proofs/runs`, not in git) |
| `PROOF_RUN_DIR` | This run's folder: made by the proofs' Playwright config for the processes it starts; not for you to set |
| `PROOF_ENGINE_PORT` | The port of the engine the proofs start (default 8014) |
| `PROOF_KEEP_OUTPUTS` | `0`: the proofs do not write the processed files (reports and contact sheets stay) |
| `LIBRARY_FETCH_USER_AGENT` | The User-Agent of the proof library's downloads (default a generic client name; Wikimedia asks for contact details on a large fetch) |
| `A1SI_WIN_DST` | `scripts/sync-to-windows.sh`: the Windows mirror's folder under `/mnt/<drive>/` (default `/mnt/c/Dev/A1SI-ImagePrep-Community`; refused unless empty or an earlier mirror) |
| `A1SI_WSL_SOURCE` | `scripts\windows\sync-mirror.ps1`: the WSL checkout as a `\\wsl.localhost\...` path |

**Adding one:** read it in the code and add it here.
