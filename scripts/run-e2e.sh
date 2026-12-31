#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
# Single-script E2E runner for A1SI-ImagePrep-Community.
#
# Responsibilities:
#   1. Validate prerequisites (`make setup` and its Node, free ports, node_modules) —
#      emits clear remediation hints if missing.
#   2. Launch Playwright via the Makefile target and follow THIS run's
#      live.log. The reporter archives the previous run into
#      e2e/test-reports/history/<start time>/ when it begins.
#   3. After completion, print a summary from results.json (also on failure)
#      and point to report.md, results.json and the HTML report.
#
# Usage:
#     scripts/run-e2e.sh                      # full suite, on a stack Playwright starts
#     scripts/run-e2e.sh smoke.spec.ts        # one spec
#     scripts/run-e2e.sh smoke.spec.ts batches.spec.ts   # multiple
#
# Exit code = Playwright exit code (0 = all passed, non-zero = failures).

set -euo pipefail
cd "$(dirname "$0")/.."

ROOT="$(pwd)"
REPORT_DIR="${ROOT}/e2e/test-reports"
LIVE_LOG="${REPORT_DIR}/live.log"
REPORT_MD="${REPORT_DIR}/report.md"
RESULTS_JSON="${REPORT_DIR}/results.json"
HTML_REPORT="${REPORT_DIR}/playwright-html/index.html"
RUN_LOG="${E2E_RUN_LOG:-/tmp/imageprep-e2e/run.log}"
mkdir -p "$(dirname "$RUN_LOG")"

cyan()    { printf "\033[36m%s\033[0m\n" "$*"; }
green()   { printf "\033[32m%s\033[0m\n" "$*"; }
red()     { printf "\033[31m%s\033[0m\n" "$*"; }
yellow()  { printf "\033[33m%s\033[0m\n" "$*"; }
gray()    { printf "\033[90m%s\033[0m\n" "$*"; }

hr() { printf -- "─%.0s" {1..72}; echo; }

# Playwright starts the native stack itself (e2e/stack/start.mjs): the engine on 8013, Vite on 3004.

cyan "▶ A1SI-ImagePrep-Community E2E"
hr

# ── 1. Prerequisite checks ────────────────────────────────────────────────
# The project's own Node (.node-version, `make node`), whatever other one this PATH has
[ -x "${ROOT}/.dev/node/bin/node" ] || { red "✗ The project's Node is not there. Run: make setup"; exit 1; }
export PATH="${ROOT}/.dev/node/bin:${PATH}"

# Reachability sanity (so we fail fast with a clear message)
for port in 3004 8013; do
  if curl -sS --max-time 2 "http://127.0.0.1:${port}/" >/dev/null 2>&1; then
    red "✗ Something already answers on port ${port}; the suite starts its own stack there. Stop it first."
    exit 1
  fi
done
[ -d engine/node_modules ] || { red "✗ The engine's packages are not installed. Run: make setup"; exit 1; }

# e2e node_modules, and Playwright's Chromium (a no-op once installed)
if [ ! -d e2e/node_modules ]; then
  yellow "• Installing e2e dependencies (one-time)..."
  make -s e2e-install
fi
(cd e2e && npx --no-install playwright install chromium >/dev/null)

green "✓ Prereqs OK"
hr

# ── 2. Prep ───────────────────────────────────────────────────────────────
# Archival of any prior run is handled INSIDE the reporter's onBegin, so it
# holds however Playwright is invoked (`make test-e2e`, `npx playwright test`).
# Here we only clear the previous run's failure artifacts. The script opens
# nothing (no editor, no browser); it prints the report paths instead.
mkdir -p "$REPORT_DIR"
rm -rf "$ROOT/e2e/test-results" 2>/dev/null

# ── 3. Launch Playwright ──────────────────────────────────────────────────
hr
cyan "▶ Running Playwright (spec args: ${*:-<all>})"
echo "  Report:   $REPORT_MD (rewritten after every test)"
echo "  Live log: $LIVE_LOG"
hr

# Run the Makefile target (cd e2e + npx).
# We background it and tail the live.log so the user sees BOTH the standard
# Playwright list reporter AND our streaming custom output.
SPEC="${*:-}"

# The previous run's live.log is still here until the reporter archives it, so
# remember its inode and follow only a NEW file (ls -i works on BSD and GNU).
inode_of() { { ls -i "$1" 2>/dev/null || true; } | awk '{print $1}'; }
OLD_LIVE_INODE="$(inode_of "$LIVE_LOG")"
OLD_RESULTS_INODE="$(inode_of "$RESULTS_JSON")"
replaced() {
  local inode
  inode="$(inode_of "$1")"
  [ -n "$inode" ] && [ "$inode" != "$2" ]
}
new_live_log() { replaced "$LIVE_LOG" "$OLD_LIVE_INODE"; }

# set +e in the subshell: errexit is inherited, and a failing run must still
# record its exit code, or the summary below never prints.
(
  set +e
  make -s test-e2e SPEC="$SPEC" > "$RUN_LOG" 2>&1
  echo "EXIT=$?" >> "$RUN_LOG"
) &
PID=$!

# Wait for the reporter to start this run's live.log (onBegin), or for make to exit.
for _ in $(seq 1 60); do
  new_live_log && break
  kill -0 "$PID" 2>/dev/null || break
  sleep 1
done

# Portable "tail -f until PID exits" — `tail --pid` is GNU-only and hangs
# forever on macOS BSD tail. Start a tail in background, watch the PID
# ourselves, then kill the tail when the make subprocess finishes.
if new_live_log; then
  WATCH_FILE="$LIVE_LOG"
else
  yellow "This run's live log didn't appear. Showing make output instead:"
  WATCH_FILE="$RUN_LOG"
fi
tail -f "$WATCH_FILE" &
TAIL_PID=$!

# Poll the make subprocess. When it exits, kill the tail.
while kill -0 "$PID" 2>/dev/null; do
  sleep 1
done
# Give tail a beat to flush the last few lines
sleep 1
kill "$TAIL_PID" 2>/dev/null || true
wait "$TAIL_PID" 2>/dev/null || true
wait "$PID" 2>/dev/null || true
EXIT_CODE="$({ grep -oE 'EXIT=[0-9]+' "$RUN_LOG" || true; } | tail -1 | cut -d= -f2)"
EXIT_CODE="${EXIT_CODE:-1}"

hr

# ── 4. Summary ────────────────────────────────────────────────────────────
# results.json is this run's only if the reporter replaced it (it archives the
# previous one first), so a run that never started can't print an old summary.
if replaced "$RESULTS_JSON" "$OLD_RESULTS_INODE"; then
  cyan "▶ Summary"
  # Field names are the reporter's computeTotals(); a test that never started is "pending".
  node -e "
    const r = require('${RESULTS_JSON}');
    const t = r.totals;
    const bad = r.status !== 'passed' || !t.total || t.failed || t.timedOut || t.interrupted || t.pending;
    const status = bad ? '\x1b[31mFAIL\x1b[0m' : '\x1b[32mPASS\x1b[0m';
    console.log('Status     :', status, '(' + r.status + ')');
    console.log('Duration   :', r.durationMs + ' ms');
    console.log('Total      :', t.total);
    console.log('Passed     :', t.passed);
    console.log('Failed     :', t.failed);
    console.log('Timed out  :', t.timedOut);
    console.log('Interrupted:', t.interrupted);
    console.log('Skipped    :', t.skipped);
    console.log('Flaky      :', t.flaky);
    console.log('Did not run:', t.pending);
    const passRate = t.total ? ((t.passed / t.total) * 100).toFixed(1) : '0.0';
    console.log('Pass rate  :', passRate + '%');
  "
  echo
  echo "Reports written to:"
  echo "  • ${REPORT_MD#$ROOT/}        ← human-readable summary + per-test details"
  echo "  • ${RESULTS_JSON#$ROOT/}     ← machine-readable JSON"
  echo "  • ${LIVE_LOG#$ROOT/}         ← streaming live log"
  if [ -f "$HTML_REPORT" ]; then
    echo "  • ${HTML_REPORT#$ROOT/}    ← interactive Playwright HTML report"
  fi
else
  red "This run wrote no results.json — Playwright probably never started. Check:"
  echo "  $RUN_LOG"
fi

hr
exit "$EXIT_CODE"
