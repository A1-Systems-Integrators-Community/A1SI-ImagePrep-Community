# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# IMAGEPREP development commands. Everything runs natively.
#
# IMAGEPREP is a desktop app: the TypeScript engine (engine/) on SQLite, a React UI and the
# Electron shell. First time: make setup. Then make desktop-dev.

.PHONY: setup node frontend-install e2e-install backend frontend test test-frontend format lint-frontend test-scripts \
        build-frontend e2e-typecheck spdx spdx-check spelling-check test-e2e \
        test-e2e-report ci desktop-token desktop-install desktop-dev desktop-check desktop-package \
        desktop-package-check engine-install engine-check engine-test engine-build engine-model \
        engine-dev engine-conformance test-e2e-engine \
        proofs-library proofs-status test-proofs proofs-publish proofs-browse test-proofs-ui \
        help

# Python is tooling only (scripts/tests), in its own throwaway venv.
PYTHON_VERSION := 3.13

# One Node for everything: the version in .node-version, which `make node` puts in .dev/node. No recipe takes the node, npm
# or npx of the PATH, and each package.json (devEngines) refuses another version. The prefix is on every command because
# macOS's make 3.81 looks a simple command up in the PATH it was started with, whatever PATH this file exports.
NODE_BIN := $(CURDIR)/.dev/node/bin
ON_NODE := env PATH="$(NODE_BIN):$$PATH"
NODE := "$(NODE_BIN)/node"
NPM := $(ON_NODE) npm
NPX := $(ON_NODE) npx

# -- Setup ---------------------------------------------------------------------

setup: node engine-install engine-model frontend-install e2e-install desktop-install desktop-token ## First time (and after a pull): Node, packages, upscale model, launch token

# scripts/fetch-node.mjs checks the download against engine/node.lock.json and nodejs.org's own list, and does nothing
# while the right version is there, unchanged. It is the one script that whatever Node is on the PATH may run.
node: ## The project's Node (.node-version) in .dev/node: fetched and checked when it is missing or another version
	@PATH="$$PATH:$(NODE_BIN)"; \
	command -v node >/dev/null || { echo "Install Node $$(cat .node-version) (https://nodejs.org/), then run this again."; exit 1; }; \
	[ -d "$(NODE_BIN)" ] || echo "Fetching Node $$(cat .node-version) into .dev/node"; \
	node scripts/fetch-node.mjs >/dev/null

frontend-install: node ## Install the frontend's packages from its lockfile, when it changed
	@if ! cmp -s frontend/package-lock.json frontend/node_modules/.imageprep-lock; then \
		$(NPM) --prefix frontend ci --no-audit --no-fund && cp frontend/package-lock.json frontend/node_modules/.imageprep-lock; \
	fi

e2e-install: node ## Install the Playwright suite's packages from its lockfile, when it changed
	@if ! cmp -s e2e/package-lock.json e2e/node_modules/.imageprep-lock; then \
		$(NPM) --prefix e2e ci --no-audit --no-fund && cp e2e/package-lock.json e2e/node_modules/.imageprep-lock; \
	fi

# -- Run ----------------------------------------------------------------------

# The engine alone, for hand-run tools: the development test launcher, so a fixed
# port and token. The app itself is make desktop-dev. Data in .dev/backend-data.
backend: engine-dev desktop-token ## The engine alone on 127.0.0.1:8013 (development)
	@IMAGEPREP_ENV=development IMAGEPREP_LAUNCH_TOKEN_FILE="$(abspath $(DESKTOP_TOKEN_FILE))" \
		exec $(NODE) engine/dist/sidecar-dev.mjs --data-dir "$(CURDIR)/.dev/backend-data" --dev-test-port 8013

frontend: frontend-install ## Run the UI's dev server on localhost:3004 (proxies the API to make backend)
	VITE_API_PROXY_TARGET=http://127.0.0.1:8013 $(NPM) --prefix frontend run dev -- --host 127.0.0.1 --port 3004 --strictPort

# -- Gates ----------------------------------------------------------------------

test: engine-test ## The engine's tests with the per-package coverage gate

format: engine-install ## Apply Prettier to the engine
	$(ENGINE_NPM) run format

lint-frontend: frontend-install ## ESLint, Prettier and tsc over the frontend
	$(NPM) --prefix frontend run lint
	$(NPM) --prefix frontend run format:check
	$(NPM) --prefix frontend run typecheck

test-frontend: frontend-install ## Frontend tests (vitest) with the coverage thresholds
	$(NPM) --prefix frontend test -- --coverage

build-frontend: frontend-install ## The frontend's production bundle
	$(NPM) --prefix frontend run build

e2e-typecheck: e2e-install ## Type-check the Playwright suite (e2e/)
	cd e2e && $(NPX) tsc --noEmit -p tsconfig.json

# Tests for scripts/ and this Makefile, in their own throwaway venv.
SCRIPT_TESTS := scripts/tests/
SCRIPT_TESTS_VENV := $(CURDIR)/.dev/script-tests-venv

test-scripts: node ## pytest over the scripts' tests
	@[ -x "$(SCRIPT_TESTS_VENV)/bin/python" ] || uv venv --quiet --python $(PYTHON_VERSION) "$(SCRIPT_TESTS_VENV)"
	@uv pip install --quiet --python "$(SCRIPT_TESTS_VENV)/bin/python" -r scripts/tests/requirements.txt
	$(ON_NODE) "$(SCRIPT_TESTS_VENV)/bin/python" -m pytest $(SCRIPT_TESTS) -v --no-header

# The E2E suite starts its own stack (e2e/stack/start.mjs): the engine's development launcher and the Vite server.
test-e2e: engine-dev frontend-install e2e-install desktop-token ## Run Playwright on a native stack it starts itself (SPEC=<file> for one; ARGS=<Playwright's own>)
	cd e2e && $(NPX) playwright install chromium && $(NPX) playwright test $(SPEC) $(ARGS)

test-e2e-report: node ## The E2E suite through scripts/run-e2e.sh
	@./scripts/run-e2e.sh $(SPEC)

# The SPDX header of every source file (scripts/lib/spdx-header.mjs says what it is and which files carry it).
SPDX := $(NODE) scripts/spdx.mjs

spdx-check: node ## Fail, listing them, when a source file lacks the SPDX header
	$(SPDX) --check

spdx: node ## Add or refresh the SPDX header on every source file (idempotent)
	$(SPDX) --write

spelling-check: node ## Fail, listing them, on a British spelling in a file or a file name (U.S. English)
	$(NODE) scripts/spelling.mjs

ci: engine-check engine-build lint-frontend test-frontend build-frontend desktop-check e2e-typecheck test-scripts spdx-check spelling-check ## Every local gate (E2E and proofs apart)

# -- Desktop shell (desktop/) -------------------------------------------------

# The dev launch token: 32 random bytes in base64url, readable by its owner only, gitignored, kept between launches.
# Never printed, and never in an argument or the environment. make backend and the E2E stack name the file to the
# engine's development launcher; the desktop shell makes its own token for each start and does not read this one.
DESKTOP_TOKEN_FILE ?= .dev/launch-token
DESKTOP_NPM := $(NPM) --prefix desktop

desktop-token: ## Write the dev launch token (.dev/launch-token, 0600) if there is none
	@umask 077; mkdir -p "$(dir $(DESKTOP_TOKEN_FILE))"; \
	if [ ! -s "$(DESKTOP_TOKEN_FILE)" ]; then \
		openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$(DESKTOP_TOKEN_FILE)"; \
	fi; \
	chmod 600 "$(DESKTOP_TOKEN_FILE)"

# Reinstalls when package-lock.json changed. Electron's package downloads its binary only when asked.
desktop-install: node ## Install the desktop shell's packages (from its lockfile) and the Electron binary
	@if ! cmp -s desktop/package-lock.json desktop/node_modules/.imageprep-lock; then \
		$(DESKTOP_NPM) ci --no-audit --no-fund && cp desktop/package-lock.json desktop/node_modules/.imageprep-lock; \
	fi
	@$(NODE) desktop/node_modules/electron/install.js

# The real native app: the shell starts the engine's sidecar (the pinned Node and the bundle, data in
# .dev/, in a folder of the app's name) and loads the UI from the Vite dev server, which this target starts and stops. On macOS it runs a
# copy of Electron.app with our name and icon (desktop/tools/dev-app.mjs; never re-signed, see there).
desktop-dev: desktop-install frontend-install engine-dev ## Run the desktop app natively (hot reload for the UI)
	$(DESKTOP_NPM) run build
	@mkdir -p .dev; $(NPM) --prefix frontend run dev -- --host 127.0.0.1 --port 3005 --strictPort > .dev/vite.log 2>&1 & VITE=$$!; \
	trap 'kill $$VITE 2>/dev/null' EXIT INT TERM; \
	for i in $$(seq 1 60); do curl -fsS -o /dev/null --max-time 2 http://127.0.0.1:3005/ 2>/dev/null && break; \
		kill -0 $$VITE 2>/dev/null || { echo 'The UI dev server did not start (is the app running already?): .dev/vite.log'; exit 1; }; sleep 1; done; \
	if [ "$$(uname -s)" = Darwin ]; then APP=$$($(NODE) desktop/tools/dev-app.mjs) && (cd desktop && "$$APP" . --dev); \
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
desktop-package: desktop-install frontend-install engine-model engine-build ## Unsigned package for this OS (desktop/release/) with the engine; publishes nothing
	$(NPM) --prefix frontend run build
	$(NODE) engine/tools/package-stage.mjs
	$(DESKTOP_NPM) run build
	cd desktop && CSC_IDENTITY_AUTO_DISCOVERY=false $(NPX) electron-builder --publish never

desktop-package-check: node ## Audit and smoke the package desktop-package made (CI also installs the artifact and launches the app)
	$(NODE) engine/tools/package-check.mjs desktop/release

# -- Engine (engine/): the TypeScript backend, an npm workspace ----------------
# Its confined workers start on the project's Node only (procs, `dropThreads`), and a procs test holds the version.

ENGINE_NPM := $(NPM) --prefix engine

# No package's install script runs: onnxruntime-node's would download GPU libraries, with no checksum, that the engine
# never loads. The engine's own `prepare` is the one that is needed, so it is run by name.
engine-install: node ## Install the engine workspace's packages (from its lockfile)
	@if ! cmp -s engine/package-lock.json engine/node_modules/.imageprep-lock; then \
		$(ENGINE_NPM) ci --ignore-scripts --no-audit --no-fund && $(NODE) engine/tools/modules.mjs && cp engine/package-lock.json engine/node_modules/.imageprep-lock; \
	fi

# The upscale model: realesrgan-x4plus.onnx in models/ (gitignored), built in TypeScript from the pinned
# checkpoint (one already in models/ is reused; a download is not kept), its SHA-256 pinned. A download
# that fails is a warning (the upscale then uses Lanczos); bytes that do not match a pin stop the build. The upscale
# tests need it. models/ is gitignored.
engine-model: engine-install ## Build models/realesrgan-x4plus.onnx from the pinned Real-ESRGAN checkpoint
	$(NODE) engine/tools/upscale-model.mjs

engine-check: engine-install engine-model ## Dependency graph, lint, format, typecheck, tests and the per-package coverage gate
	$(ENGINE_NPM) run check

engine-test: engine-install engine-model ## Engine tests with the per-package coverage gate
	$(ENGINE_NPM) test

engine-build: engine-install ## Bundle the sidecar (and worker entries) with esbuild into engine/dist/
	$(ENGINE_NPM) run build

engine-dev: engine-model engine-build ## A runnable engine in engine/dist/

# Conformance: the stored traces and goldens (the engine's behavior contract),
# against the built sidecar. ENGINE=stub is the stub that proves the harness (docs/reference/testing.md).
engine-conformance: engine-install engine-model $(if $(filter stub,$(ENGINE)),,engine-build) ## The report: traces, coverage, goldens step by step, Playwright's size (ENGINE=stub proves the harness; ARGS=--strict|--json|--no-suites)
	$(ON_NODE) node engine/tools/conformance.mjs report --target $(if $(filter stub,$(ENGINE)),stub,ts) $(ARGS)

test-e2e-engine: e2e-install desktop-token ## The API check through Playwright, no browser (ENGINE=stub|ts; ts needs engine-build)
	ENGINE=$(or $(ENGINE),stub) $(NPM) --prefix e2e exec -- playwright test --config e2e/engine/playwright.config.ts

# -- The proof suite (e2e/proofs/README.md) ----------------------------------------------------------------
# Evidence of what the app can do and how well: public images (and the variants made from them) go through the
# real engine in batches, every output is measured, and a report is written. The library is not in git (PROOF_LIBRARY_DIR
# moves it); nothing here deletes it.

proofs-library: e2e-install ## Fetch the public sources (pinned by SHA-256), plan and build the derived variants, verify (first run: hours, paced for the hosts)
	$(NODE) e2e/proofs/tools/library.mjs fetch
	$(NODE) e2e/proofs/tools/library.mjs plan
	$(NODE) e2e/proofs/tools/library.mjs derive
	$(NODE) e2e/proofs/tools/library.mjs verify --quick

proofs-status: e2e-install ## What the proof library holds, what is missing
	$(NODE) e2e/proofs/tools/library.mjs status

# PROFILE=quick (minutes), standard (the default) or full (every scenario, large batches); SPEC=<file>
# for one spec; ONLY=<regex> for scenarios whose id or title match. Reports in e2e/proofs/runs/<run>/report.md.
test-proofs: engine-dev e2e-install desktop-token ## Run the proof suite on a native engine (PROFILE=quick|standard|full, SPEC=, ONLY=)
	cd e2e && PROOF_PROFILE=$(or $(PROFILE),standard) $(if $(ONLY),PROOF_ONLY='$(ONLY)') $(NPX) playwright test -c proofs/playwright.config.ts $(SPEC)

test-proofs-ui: engine-dev frontend-install e2e-install desktop-token ## The library's files through the app's screens (ONLY=<regex>)
	cd e2e && $(NPX) playwright install chromium && $(NPX) playwright test -c proofs/ui/playwright.config.ts $(if $(ONLY),-g '$(ONLY)')

proofs-publish: node ## Copy the newest run's report into docs/proofs/runs/ (RUN=<id> for another; WITH_SHEETS=1 adds the contact sheets)
	$(NODE) e2e/proofs/tools/publish.mjs $(RUN) $(if $(WITH_SHEETS),--with-sheets) $(ARGS)

proofs-browse: engine-dev frontend-install e2e-install desktop-token ## Look at a run's data in the app (RUN=<id>, FRESH=1 copies it again)
	cd e2e && $(NPX) playwright install chromium && $(if $(RUN),RUN='$(RUN)') $(if $(FRESH),FRESH=1) $(ON_NODE) node proofs/tools/browse.mjs

# -- Help ----------------------------------------------------------------------

help: ## Show this help
	@grep -hE '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | sort | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-24s\033[0m %s\n", $$1, $$2}'

.DEFAULT_GOAL := help
