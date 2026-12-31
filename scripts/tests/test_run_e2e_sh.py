# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
"""
Tests for scripts/run-e2e.sh — the single-script E2E runner.

These tests do NOT invoke Playwright (too slow + needs the full stack).
They verify the script's portable shell semantics — specifically the
class of bug where GNU-only
utilities (`realpath --relative-to`, `tail --pid`) that silently fail
on macOS BSD tools.

Run with: `python -m pytest scripts/tests/test_run_e2e_sh.py -v`.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
RUN_E2E_SH = REPO_ROOT / "scripts" / "run-e2e.sh"


class TestPortableShellSemantics:
    """The script must work on both macOS BSD and Linux GNU userlands."""

    def test_script_passes_bash_syntax_check(self) -> None:
        """`bash -n` catches syntax errors without executing the script."""
        result = subprocess.run(
            ["bash", "-n", str(RUN_E2E_SH)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode == 0, (
            f"bash syntax error in scripts/run-e2e.sh:\n{result.stderr}"
        )

    def test_script_uses_no_gnu_only_realpath_flag(self) -> None:
        """`realpath --relative-to=` is GNU-only; it silently fails on macOS.

        Without the fix every "Reports written to:"
        line prints "realpath: illegal option -- --". The fix is the
        portable parameter expansion ${PATH#$ROOT/}.
        """
        content = RUN_E2E_SH.read_text()
        assert "realpath --relative-to" not in content, (
            "scripts/run-e2e.sh uses `realpath --relative-to` which is GNU-only "
            "and fails on macOS BSD tools. Use ${VAR#$PREFIX/} parameter "
            "expansion instead."
        )

    def test_script_does_not_use_gnu_only_tail_pid_flag(self) -> None:
        """`tail --pid=` is GNU-only; macOS BSD `tail` ignores it and runs forever.

        Reproduced earlier: the script hung indefinitely after Playwright
        exited because tail kept waiting on a dead PID it couldn't recognize.
        The fix is the kill -0 polling loop already in the script.
        """
        content = RUN_E2E_SH.read_text()
        assert "tail --pid=" not in content and "tail -f --pid" not in content, (
            "scripts/run-e2e.sh uses `tail --pid=` which is GNU-only and "
            "causes the script to hang forever on macOS. Use a `kill -0` "
            "poll loop on the watched PID instead."
        )

    def test_script_sets_strict_mode(self) -> None:
        """`set -euo pipefail` catches common bash bugs early."""
        content = RUN_E2E_SH.read_text()
        assert "set -euo pipefail" in content, (
            "scripts/run-e2e.sh must use `set -euo pipefail` so unset "
            "variables, command failures, and pipeline failures abort early."
        )

    def test_script_is_executable(self) -> None:
        """The script must have the executable bit set."""
        import stat

        mode = RUN_E2E_SH.stat().st_mode
        assert mode & stat.S_IXUSR, "scripts/run-e2e.sh missing user-exec bit"

    def test_script_validates_prereqs_before_invoking_playwright(self) -> None:
        """The script must check for the project's Node before running tests, and needs no Docker."""
        content = RUN_E2E_SH.read_text()
        assert content.index(".dev/node/bin/node") < content.index("make -s test-e2e")
        assert "docker" not in content.lower()

    def test_script_archival_lives_in_reporter_not_script(self) -> None:
        """Archival must live in the reporter so it fires for any Playwright invocation.

        Background: the original archival lived in scripts/run-e2e.sh, but
        running Playwright via `make test-e2e` (or any path that bypassed
        the script) would silently overwrite prior reports. The fix moved
        archival into e2e/reporters/comprehensive-reporter.ts onBegin.
        """
        content = RUN_E2E_SH.read_text()
        # Archival markers that should NOT be in the script:
        assert "mv \"$REPORT_DIR" not in content, (
            "scripts/run-e2e.sh should NOT contain archival mv commands. "
            "Archival is the reporter's job (e2e/reporters/"
            "comprehensive-reporter.ts archivePriorRunIfAny) so it fires "
            "regardless of how Playwright is invoked."
        )


class TestPortableExpansionBehavior:
    """Verify the `${VAR#$PREFIX/}` substitution we replaced realpath with."""

    def test_parameter_expansion_strips_prefix(self) -> None:
        """The portable substitution we use produces the expected relative path."""
        result = subprocess.run(
            ["bash", "-c",
             'ROOT=/a/b/c; FILE=/a/b/c/d/e.txt; echo "${FILE#$ROOT/}"'],
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode == 0
        assert result.stdout.strip() == "d/e.txt"

    def test_parameter_expansion_passes_through_when_no_match(self) -> None:
        """If $FILE isn't under $ROOT, the substitution leaves it unchanged."""
        result = subprocess.run(
            ["bash", "-c",
             'ROOT=/a/b/c; FILE=/x/y.txt; echo "${FILE#$ROOT/}"'],
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode == 0
        assert result.stdout.strip() == "/x/y.txt"


# ---------------------------------------------------------------------------
# Behavior: the runner against stubbed tools
# ---------------------------------------------------------------------------

_STUB_OK = "#!/bin/sh\nexit 0\n"
# curl records its arguments, so a test can see which URLs the runner checked. It fails by default: nothing answers
# on the stack's ports, as the runner needs. A test passes CURL_EXIT=0 to play a port that is taken.
_STUB_CURL = '#!/bin/sh\necho "curl $*" >> "$TOOL_CALLS"\nexit "${CURL_EXIT:-1}"\n'
# Editors on PATH: the runner must never open one.
_STUB_EDITOR = '#!/bin/sh\necho "$0 $*" >> "$EDITOR_CALLS"\nexit 0\n'

_STUB_OTHER_NODE = '#!/bin/sh\necho "other node $*" >> "$TOOL_CALLS"\nexit 1\n'

# Plays the reporter: archives the previous run (as archivePriorRunIfAny does), then
# writes this run's live.log and results.json, then exits like Playwright.
_STUB_MAKE = """#!/bin/bash
echo "make $* FRONTEND_URL=${FRONTEND_URL:-} BACKEND_URL=${BACKEND_URL:-}" >> "$TOOL_CALLS"
R="$PWD/e2e/test-reports"
sleep 2
mkdir -p "$R/history/previous"
mv "$R/live.log" "$R/results.json" "$R/history/previous/" 2>/dev/null
echo "# NEW RUN" > "$R/live.log"
for i in 1 2 3; do echo "PASS new-test-$i" >> "$R/live.log"; sleep 0.3; done
cat > "$R/results.json" <<JSON
{"status": "$STUB_STATUS", "durationMs": 1234,
 "totals": {"total": 5, "pending": $STUB_PENDING, "running": 0, "completed": $((5 - STUB_PENDING)),
            "passed": $((5 - STUB_PENDING - STUB_FAILED)), "flaky": 0, "failed": $STUB_FAILED,
            "timedOut": 0, "skipped": 0, "interrupted": 0}}
JSON
echo "Finished NEW RUN" >> "$R/live.log"
sleep 1.5
exit "$STUB_EXIT"
"""


def _run_stubbed(
    tmp_path: Path,
    *,
    status: str,
    failed: int,
    pending: int,
    exit_code: int,
    setup: bool = True,
    extra_env: dict[str, str] | None = None,
):
    """Run a copy of run-e2e.sh in a fake repo whose previous run is still in test-reports/."""
    import os
    import shutil

    repo = tmp_path / "repo"
    (repo / "scripts").mkdir(parents=True)
    script = repo / "scripts" / "run-e2e.sh"
    shutil.copy2(RUN_E2E_SH, script)
    (repo / "e2e" / "node_modules").mkdir(parents=True)
    node = shutil.which("node")
    if node is None:
        pytest.fail("node is required to run scripts/run-e2e.sh")
    if setup:
        (repo / "engine" / "node_modules").mkdir(parents=True)
        (repo / ".dev" / "node" / "bin").mkdir(parents=True)
        (repo / ".dev" / "node" / "bin" / "node").symlink_to(node)
    reports = repo / "e2e" / "test-reports"
    reports.mkdir()
    (reports / "live.log").write_text("# OLD RUN\nFinished OLD RUN\n")
    (reports / "results.json").write_text('{"status": "passed", "durationMs": 1, "totals": {}}')
    (reports / "report.md").write_text("old report\n")

    stubs = tmp_path / "bin"
    stubs.mkdir()
    for name, body in {
        "curl": _STUB_CURL,
        "npx": _STUB_OK,
        "code": _STUB_EDITOR,
        "cursor": _STUB_EDITOR,
        "open": _STUB_EDITOR,
        "make": _STUB_MAKE,
    }.items():
        (stubs / name).write_text(body)
        (stubs / name).chmod(0o755)
    # Another Node on the PATH: the runner must not take it
    (stubs / "node").write_text(_STUB_OTHER_NODE)
    (stubs / "node").chmod(0o755)

    env = {
        "PATH": f"{stubs}:/usr/bin:/bin",
        "HOME": str(tmp_path),
        "E2E_RUN_LOG": str(tmp_path / "run.log"),
        "EDITOR_CALLS": str(tmp_path / "editor-calls.log"),
        "TOOL_CALLS": str(tmp_path / "tool-calls.log"),
        "STUB_STATUS": status,
        "STUB_FAILED": str(failed),
        "STUB_PENDING": str(pending),
        "STUB_EXIT": str(exit_code),
    }
    env.update(extra_env or {})
    bash = shutil.which("bash") or "/bin/bash"
    return subprocess.run(
        [bash, str(script)], capture_output=True, text=True, env=env, timeout=90, check=False, cwd=os.getcwd()
    )


class TestRunnerBehavior:
    """Follow this run's live.log, never print `undefined`, summarize failed runs too."""

    def test_failed_run_follows_new_log_and_prints_its_summary(self, tmp_path: Path) -> None:
        result = _run_stubbed(tmp_path, status="failed", failed=1, pending=2, exit_code=1)
        out = result.stdout

        assert result.returncode == 1, out + result.stderr
        assert "# NEW RUN" in out and "Finished NEW RUN" in out, f"didn't follow this run's live.log:\n{out}"
        assert "OLD RUN" not in out, f"followed the previous run's live.log:\n{out}"
        assert "Summary" in out, f"no summary after a failed run:\n{out}"
        assert "Did not run: 2" in out
        assert "Failed     : 1" in out
        assert "FAIL" in out
        assert "undefined" not in out

    def test_passing_run_reports_pass_with_counts(self, tmp_path: Path) -> None:
        result = _run_stubbed(tmp_path, status="passed", failed=0, pending=0, exit_code=0)
        out = result.stdout

        assert result.returncode == 0, out + result.stderr
        assert "Passed     : 5" in out
        assert "Did not run: 0" in out
        assert "PASS" in out and "FAIL" not in out
        assert "undefined" not in out

    def test_runner_opens_nothing(self, tmp_path: Path) -> None:
        """The runner prints the report paths; it never opens an editor or a browser."""
        result = _run_stubbed(tmp_path, status="passed", failed=0, pending=0, exit_code=0)

        calls = tmp_path / "editor-calls.log"
        assert not calls.exists(), f"run-e2e.sh opened something: {calls.read_text()}"
        assert "report.md" in result.stdout


class TestRunnerStack:
    """The runner needs `make setup` and free ports (the suite starts its own stack), then runs make test-e2e."""

    def _calls(self, tmp_path: Path) -> str:
        calls = tmp_path / "tool-calls.log"
        return calls.read_text() if calls.exists() else ""

    def test_checks_the_ports_and_runs_make(self, tmp_path: Path) -> None:
        result = _run_stubbed(tmp_path, status="passed", failed=0, pending=0, exit_code=0)
        calls = self._calls(tmp_path)

        assert result.returncode == 0, result.stdout + result.stderr
        for port in ("3004", "8013"):
            assert f"http://127.0.0.1:{port}/" in calls, calls
        assert "make -s test-e2e SPEC=" in calls, calls
        assert "other node" not in calls, calls

    def test_stops_before_setup(self, tmp_path: Path) -> None:
        result = _run_stubbed(tmp_path, status="passed", failed=0, pending=0, exit_code=0, setup=False)

        assert result.returncode == 1, result.stdout + result.stderr
        assert "make setup" in result.stdout
        assert "make -s" not in self._calls(tmp_path)

    def test_stops_when_a_port_is_taken(self, tmp_path: Path) -> None:
        result = _run_stubbed(
            tmp_path, status="passed", failed=0, pending=0, exit_code=0, extra_env={"CURL_EXIT": "0"}
        )

        assert result.returncode == 1, result.stdout + result.stderr
        assert "already answers on port" in result.stdout
        assert "make -s" not in self._calls(tmp_path)


def test_the_stack_the_suite_starts_uses_the_ports_stack_ts_names() -> None:
    """e2e/engine/stack.mjs (which start.mjs uses), the runner's port check and e2e/helpers/stack.ts agree on the ports."""
    stack_ts = (REPO_ROOT / "e2e" / "helpers" / "stack.ts").read_text()
    start = (REPO_ROOT / "e2e" / "stack" / "start.mjs").read_text()
    command = (REPO_ROOT / "e2e" / "engine" / "stack.mjs").read_text()
    runner = RUN_E2E_SH.read_text()
    assert "http://localhost:3004" in stack_ts and "http://127.0.0.1:8013" in stack_ts
    assert "ts: 8013" in command and "engineCommand" in start
    for text in (start, runner):
        assert "3004" in text
    assert "8013" in runner
