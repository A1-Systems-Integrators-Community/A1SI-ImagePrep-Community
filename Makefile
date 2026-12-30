# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# IMAGEPREP development commands. Everything runs natively.
#
# IMAGEPREP is a desktop app: the TypeScript engine (engine/) on SQLite, a React UI and the
# Electron shell. First time: make setup. Then make desktop-dev.

.PHONY: setup frontend-install backend frontend test test-frontend format lint-frontend test-scripts build-frontend e2e-typecheck spdx spdx-check spelling-check test-e2e \
        test-e2e-report ci desktop-token desktop-install desktop-dev desktop-check desktop-package \
        desktop-package-check engine-install engine-check engine-test engine-build engine-node engine-model \
        engine-dev engine-conformance test-e2e-engine \
        proofs-library proofs-status test-proofs proofs-publish proofs-browse test-proofs-ui \
        help

# Python is tooling only (scripts/tests), in its own throwaway venv.
PYTHON_VERSION := 3.13
# The pinned Node (make engine-node), which runs the engine.
PINNED_NODE := $(CURDIR)/.dev/node/bin/node

# -- Setup ---------------------------------------------------------------------

setup: engine-install engine-node engine-model frontend-install desktop-install desktop-token ## First time (and after a pull): packages, pinned Node, upscale model, launch token

frontend-install: ## Install the frontend's packages from its lockfile, when it changed
	@if ! cmp -s frontend/package-lock.json frontend/node_modules/.imageprep-lock; then \
		npm --prefix frontend ci --no-audit --no-fund && cp frontend/package-lock.json frontend/node_modules/.imageprep-lock; \
	fi

# -- Run ----------------------------------------------------------------------

# The engine alone, for hand-run tools: the development test launcher, so a fixed
# port and token. The app itself is make desktop-dev. Data in .dev/backend-data.
backend: engine-dev desktop-token ## The engine alone on 127.0.0.1:8013 (development)
	@IMAGEPREP_ENV=development IMAGEPREP_LAUNCH_TOKEN_FILE="$(abspath $(DESKTOP_TOKEN_FILE))" \
		exec "$(PINNED_NODE)" engine/dist/sidecar-dev.mjs --data-dir "$(CURDIR)/.dev/backend-data" --dev-test-port 8013

frontend: frontend-install ## Run the UI's dev server on localhost:3004 (proxies the API to make backend)
	VITE_API_PROXY_TARGET=http://127.0.0.1:8013 npm --prefix frontend run dev -- --host 127.0.0.1 --port 3004 --strictPort

# -- Gates ----------------------------------------------------------------------

test: engine-test ## The engine's tests with the per-package coverage gate

format: engine-install ## Apply Prettier to the engine
	npm --prefix engine run format

lint-frontend: frontend-install ## ESLint, Prettier and tsc over the frontend
	npm --prefix frontend run lint
	npm --prefix frontend run format:check
	npm --prefix frontend run typecheck

test-frontend: frontend-install ## Frontend tests (vitest) with the coverage thresholds
	npm --prefix frontend test -- --coverage

build-frontend: frontend-install ## The frontend's production bundle
	npm --prefix frontend run build

e2e-typecheck: ## Type-check the Playwright suite (e2e/)
	@if ! cmp -s e2e/package-lock.json e2e/node_modules/.imageprep-lock; then \
		npm --prefix e2e ci --no-audit --no-fund && cp e2e/package-lock.json e2e/node_modules/.imageprep-lock; \
	fi
	cd e2e && npx tsc --noEmit -p tsconfig.json

# Tests for scripts/ and this Makefile, in their own throwaway venv.
SCRIPT_TESTS := scripts/tests/
SCRIPT_TESTS_VENV := $(CURDIR)/.dev/script-tests-venv

test-scripts: ## pytest over the scripts' tests
	@[ -x "$(SCRIPT_TESTS_VENV)/bin/python" ] || uv venv --quiet --python $(PYTHON_VERSION) "$(SCRIPT_TESTS_VENV)"
	@uv pip install --quiet --python "$(SCRIPT_TESTS_VENV)/bin/python" -r scripts/tests/requirements.txt
	"$(SCRIPT_TESTS_VENV)/bin/python" -m pytest $(SCRIPT_TESTS) -v --no-header

# The E2E suite starts its own stack (e2e/stack/start.mjs): the engine's development launcher and the Vite server.
test-e2e: engine-dev frontend-install desktop-token ## Run Playwright on a native stack it starts itself (SPEC=<file> for one; ARGS=<Playwright's own>)
	@[ -d e2e/node_modules ] || npm --prefix e2e ci --no-audit --no-fund
	cd e2e && npx playwright install chromium && npx playwright test $(SPEC) $(ARGS)

test-e2e-report: ## The E2E suite through scripts/run-e2e.sh
	@./scripts/run-e2e.sh $(SPEC)

# The SPDX header of every source file (scripts/lib/spdx-header.mjs says what it is and which files carry it).
SPDX := node scripts/spdx.mjs

spdx-check: ## Fail, listing them, when a source file lacks the SPDX header
	$(SPDX) --check

spdx: ## Add or refresh the SPDX header on every source file (idempotent)
	$(SPDX) --write

spelling-check: ## Fail, listing them, on a British spelling in a file or a file name (U.S. English)
	node scripts/spelling.mjs

ci: engine-check engine-build lint-frontend test-frontend build-frontend desktop-check e2e-typecheck test-scripts spdx-check spelling-check ## Every local gate (E2E and proofs apart)

# -- Desktop shell (desktop/) -------------------------------------------------
# Node 22.

# The dev launch token: 32 random bytes in base64url, readable by its owner only, gitignored, kept between launches.
# Never printed, and never in an argument or the environment. make backend and the E2E stack name the file to the
# engine's development launcher; the desktop shell makes its own token for each start and does not read this one.
DESKTOP_TOKEN_FILE ?= .dev/launch-token
DESKTOP_NPM := npm --prefix desktop

desktop-token: ## Write the dev launch token (.dev/launch-token, 0600) if there is none
	@umask 077; mkdir -p "$(dir $(DESKTOP_TOKEN_FILE))"; \
	if [ ! -s "$(DESKTOP_TOKEN_FILE)" ]; then \
		openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$(DESKTOP_TOKEN_FILE)"; \
	fi; \
	chmod 600 "$(DESKTOP_TOKEN_FILE)"

# Reinstalls when package-lock.json changed. Electron's package downloads its binary only when asked.
desktop-install: ## Install the desktop shell's packages (from its lockfile) and the Electron binary
	@if ! cmp -s desktop/package-lock.json desktop/node_modules/.imageprep-lock; then \
		$(DESKTOP_NPM) ci --no-audit --no-fund && cp desktop/package-lock.json desktop/node_modules/.imageprep-lock; \
	fi
	@node desktop/node_modules/electron/install.js

# The real native app: the shell starts the engine's sidecar (the pinned Node and the bundle, data in
# .dev/, in a folder of the app's name) and loads the UI from the Vite dev server, which this target starts and stops. On macOS it runs a
# copy of Electron.app with our name and icon (desktop/tools/dev-app.mjs; never re-signed, see there).
desktop-dev: desktop-install frontend-install engine-dev ## Run the desktop app natively (hot reload for the UI)
	$(DESKTOP_NPM) run build
	@mkdir -p .dev; npm --prefix frontend run dev -- --host 127.0.0.1 --port 3005 --strictPort > .dev/vite.log 2>&1 & VITE=$$!; \
	trap 'kill $$VITE 2>/dev/null' EXIT INT TERM; \
	for i in $$(seq 1 60); do curl -fsS -o /dev/null --max-time 2 http://127.0.0.1:3005/ 2>/dev/null && break; \
		kill -0 $$VITE 2>/dev/null || { echo 'The UI dev server did not start (is the app running already?): .dev/vite.log'; exit 1; }; sleep 1; done; \
	if [ "$$(uname -s)" = Darwin ]; then APP=$$(node desktop/tools/dev-app.mjs) && (cd desktop && "$$APP" . --dev); \
	else $(DESKTOP_NPM) run start -- --dev; fi

desktop-check: desktop-install ## Lint, format check, typecheck and test the desktop shell
	$(DESKTOP_NPM) run lint
	$(DESKTOP_NPM) run format:check
	$(DESKTOP_NPM) run typecheck
	$(DESKTOP_NPM) test -- --coverage
	$(DESKTOP_NPM) run build

# An unsigned package for this OS with the TypeScript engine inside (the pinned Node, the bundle, the natives, the
# models, the built UI), then `make desktop-package-check` audits and smoke tests what electron-builder made. Nothing is signed,
# notarized or published (set IMAGEPREP_SIGN_IDENTITY only for a real signing run).
desktop-package: desktop-install frontend-install engine-node engine-model engine-build ## Unsigned package for this OS (desktop/release/) with the engine; publishes nothing
	npm --prefix frontend run build
	node engine/tools/package-stage.mjs
	$(DESKTOP_NPM) run build
	cd desktop && CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --publish never

desktop-package-check: ## Audit and smoke the package desktop-package made (CI also installs the artifact and launches the app)
	node engine/tools/package-check.mjs desktop/release

# -- Engine (engine/): the TypeScript backend, an npm workspace ----------------
# Its gates run on the pinned Node (engine/.node-version), as CI's do: a procs test asserts it. make engine-node
# fetches that one to .dev/node/ (scripts/fetch-node.mjs: SHA-256 from engine/node.lock.json and nodejs.org), and once
# it is there every target that runs the engine puts it first on PATH, as scripts/windows/imageprep.ps1 does. The
# others (install, build) run on the host's Node (22 or 24).

ENGINE_NPM := npm --prefix engine
# What runs the engine runs it on the pinned Node: on another its confined workers do not start (procs, `dropThreads`).
ON_PINNED_NODE := $(if $(wildcard $(PINNED_NODE)),env PATH="$(CURDIR)/.dev/node/bin:$$PATH" )
ENGINE_GATE_NPM := $(ON_PINNED_NODE)$(ENGINE_NPM)

# No package's install script runs: onnxruntime-node's would download GPU libraries, with no checksum, that the engine
# never loads. The engine's own `prepare` is the one that is needed, so it is run by name.
engine-install: ## Install the engine workspace's packages (from its lockfile)
	@if ! cmp -s engine/package-lock.json engine/node_modules/.imageprep-lock; then \
		$(ENGINE_NPM) ci --ignore-scripts --no-audit --no-fund && node engine/tools/modules.mjs && cp engine/package-lock.json engine/node_modules/.imageprep-lock; \
	fi

# The upscale model: realesrgan-x4plus.onnx in models/ (gitignored), built in TypeScript from the pinned
# checkpoint (one already in models/ is reused; a download is not kept), its SHA-256 pinned. A download
# that fails is a warning (the upscale then uses Lanczos); bytes that do not match a pin stop the build. The upscale
# tests need it. models/ is gitignored.
engine-model: engine-install ## Build models/realesrgan-x4plus.onnx from the pinned Real-ESRGAN checkpoint
	node engine/tools/upscale-model.mjs

engine-check: engine-install engine-model ## Dependency graph, lint, format, typecheck, tests and the per-package coverage gate
	$(ENGINE_GATE_NPM) run check

engine-test: engine-install engine-model ## Engine tests with the per-package coverage gate
	$(ENGINE_GATE_NPM) test

engine-build: engine-install ## Bundle the sidecar (and worker entries) with esbuild into engine/dist/
	$(ENGINE_NPM) run build

engine-dev: engine-node engine-model engine-build ## A runnable engine in engine/dist/

engine-node: ## Fetch the pinned Node to .dev/node/ and verify its SHA-256
	node scripts/fetch-node.mjs

# Conformance: the stored traces and goldens (the engine's behavior contract),
# against the built sidecar. ENGINE=stub is the stub that proves the harness (docs/reference/testing.md).
ENGINE_CONFORMANCE := $(ON_PINNED_NODE)node engine/tools/conformance.mjs

engine-conformance: engine-install engine-model $(if $(filter stub,$(ENGINE)),,engine-build) ## The report: traces, coverage, goldens step by step, Playwright's size (ENGINE=stub proves the harness; ARGS=--strict|--json|--no-suites)
	$(ENGINE_CONFORMANCE) report --target $(if $(filter stub,$(ENGINE)),stub,ts) $(ARGS)

test-e2e-engine: desktop-token ## The API check through Playwright, no browser (ENGINE=stub|ts; ts needs engine-build)
	@[ -d e2e/node_modules ] || npm --prefix e2e ci --no-audit --no-fund
	$(ON_PINNED_NODE)ENGINE=$(or $(ENGINE),stub) npm --prefix e2e exec -- playwright test --config e2e/engine/playwright.config.ts

# -- The proof suite (e2e/proofs/README.md) ----------------------------------------------------------------
# Evidence of what the app can do and how well: public images (and the variants made from them) go through the
# real engine in batches, every output is measured, and a report is written. The library is not in git (PROOF_LIBRARY_DIR
# moves it); nothing here deletes it.

proofs-library: ## Fetch the public sources (pinned by SHA-256), plan and build the derived variants, verify (first run: hours, paced for the hosts)
	@[ -d e2e/node_modules ] || npm --prefix e2e ci --no-audit --no-fund
	node e2e/proofs/tools/library.mjs fetch
	node e2e/proofs/tools/library.mjs plan
	node e2e/proofs/tools/library.mjs derive
	node e2e/proofs/tools/library.mjs verify --quick

proofs-status: ## What the proof library holds, what is missing
	@[ -d e2e/node_modules ] || npm --prefix e2e ci --no-audit --no-fund
	node e2e/proofs/tools/library.mjs status

# PROFILE=quick (minutes), standard (the default) or full (every scenario, large batches); SPEC=<file>
# for one spec; ONLY=<regex> for scenarios whose id or title match. Reports in e2e/proofs/runs/<run>/report.md.
test-proofs: engine-dev desktop-token ## Run the proof suite on a native engine (PROFILE=quick|standard|full, SPEC=, ONLY=)
	@[ -d e2e/node_modules ] || npm --prefix e2e ci --no-audit --no-fund
	cd e2e && PROOF_PROFILE=$(or $(PROFILE),standard) $(if $(ONLY),PROOF_ONLY='$(ONLY)') npx playwright test -c proofs/playwright.config.ts $(SPEC)

test-proofs-ui: engine-dev frontend-install desktop-token ## The library's files through the app's screens (ONLY=<regex>)
	@[ -d e2e/node_modules ] || npm --prefix e2e ci --no-audit --no-fund
	cd e2e && npx playwright install chromium && npx playwright test -c proofs/ui/playwright.config.ts $(if $(ONLY),-g '$(ONLY)')

proofs-publish: ## Copy the newest run's report into docs/proofs/runs/ (RUN=<id> for another; WITH_SHEETS=1 adds the contact sheets)
	node e2e/proofs/tools/publish.mjs $(RUN) $(if $(WITH_SHEETS),--with-sheets) $(ARGS)

proofs-browse: engine-dev frontend-install desktop-token ## Look at a run's data in the app (RUN=<id>, FRESH=1 copies it again)
	@[ -d e2e/node_modules ] || npm --prefix e2e ci --no-audit --no-fund
	cd e2e && npx playwright install chromium && $(if $(RUN),RUN='$(RUN)') $(if $(FRESH),FRESH=1) node proofs/tools/browse.mjs

# -- Help ----------------------------------------------------------------------

help: ## Show this help
	@grep -hE '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | sort | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-24s\033[0m %s\n", $$1, $$2}'

.DEFAULT_GOAL := help
