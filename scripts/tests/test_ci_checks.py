# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
"""
The required checks and the secret scans, read from .github/ (no GitHub API).

- Every required check runs on every pull request into main, whatever it changes.
- Secret Detection scans only the commits a branch brings; the all-branches scan covers every branch, blocks
  nothing, and splits its privileges: the job running gitleaks reads, the job filing the issue writes issues only.
  Both pin their actions by commit, and both read merge commits with --remerge-diff.

Run with: `python -m pytest scripts/tests/test_ci_checks.py -v`.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = REPO_ROOT / ".github" / "workflows"
RULESET = REPO_ROOT / ".github" / "rulesets" / "required-checks.json"
GITHUB_ACTIONS_APP = 15368


def _required() -> list[dict]:
    rules = json.loads(RULESET.read_text())["rules"]
    (checks,) = [r["parameters"]["required_status_checks"] for r in rules if r["type"] == "required_status_checks"]
    return checks


def _job_names(text: str) -> set[str]:
    """Job display names (`name:` four spaces in, under `jobs:`); matrix-templated names are skipped."""
    jobs = text.split("\njobs:\n", 1)[1]
    return {n.strip().strip('"') for n in re.findall(r"^    name: (.+)$", jobs, re.MULTILINE) if "${{" not in n}


def test_every_check_of_a_pull_request_is_required() -> None:
    """What starts on a pull request, and the ruleset's list, are the same: a check nobody requires is one nobody reads."""
    required = {c["context"] for c in _required()}
    assert {c["integration_id"] for c in _required()} == {GITHUB_ACTIONS_APP}
    on_pull_requests = {
        name
        for path in WORKFLOWS.glob("*.yml")
        if re.search(r"^  pull_request:", path.read_text(), re.MULTILINE)
        for name in _job_names(path.read_text())
    }
    assert on_pull_requests == required


def test_no_workflow_uses_a_secret() -> None:
    """A pull request from a fork runs this repository's workflows: they hold nothing to take."""
    for path in WORKFLOWS.glob("*.yml"):
        assert not re.search(r"secrets\.\w", path.read_text()), path.name
        assert "pull_request_target" not in path.read_text(), path.name


def test_every_required_check_runs_on_every_pr_into_main() -> None:
    """A required check that doesn't start on a pull request, or that a paths filter skips, blocks every merge."""
    by_name = {name: path for path in WORKFLOWS.glob("*.yml") for name in _job_names(path.read_text())}
    for check in _required():
        text = by_name[check["context"]].read_text()
        assert re.search(r"^  pull_request:\n    branches: \[main\]\n", text, re.MULTILINE), check["context"]
        assert "paths:" not in text, check["context"]


def test_secret_detection_scans_only_the_change() -> None:
    text = (WORKFLOWS / "gitleaks.yml").read_text()
    assert 'range="origin/${BASE_REF}..HEAD"' in text  # a PR: its own commits
    assert 'range="HEAD"' in text  # a push to main: main's history
    assert '--log-opts="--full-history --remerge-diff ${RANGE}"' in text  # merge commits' own changes too
    assert "--all" not in text, "the required check must not scan other branches"
    assert "github.event.pull_request.head.sha" in text  # the head commit, not GitHub's merge commit
    assert re.search(r"name: Secret Detection\n\s+runs-on: \S+\n\s+timeout-minutes: \d+", text)


def test_secret_detection_refuses_an_inline_allow_marker_before_scanning() -> None:
    text = (WORKFLOWS / "gitleaks.yml").read_text()
    refuse = text.index('bash scripts/ci/refuse-inline-allow.sh "${RANGE}"')
    assert refuse < text.index("run: gitleaks git "), "refuse the marker before trusting the scan"
    assert "if: github.event_name == 'pull_request'" in text[text.rindex("- name:", 0, refuse) : refuse]


def test_all_branches_scan_covers_every_branch_without_blocking_or_extra_rights() -> None:
    text = (WORKFLOWS / "secret-scan-nightly.yml").read_text()
    assert '--log-opts="--full-history --remerge-diff --all"' in text
    assert re.search(r"^  workflow_dispatch:", text, re.MULTILINE)
    assert re.search(r"^permissions: \{\}$", text, re.MULTILINE), "no workflow-wide token rights"
    jobs = text.split("\njobs:\n", 1)[1]
    scan, issue = re.split(r"^  issue:\n", jobs, maxsplit=1, flags=re.MULTILINE)
    assert re.search(r"permissions:\n\s+contents: read\n\s+outputs:", scan), "the gitleaks job may only read"
    assert re.search(r"permissions:\n\s+issues: write\n\s+steps:", issue), "the issue job may only write issues"
    assert "uses:" not in issue, "the issue job runs only GitHub's gh CLI"
    secrets = set(re.findall(r"secrets\.(\w+)", text))
    assert not secrets, f"no secrets beyond the workflow token: {secrets}"
    assert ".Match" not in text and ".Secret" not in text, "the issue never quotes the finding"
    # A clean run only comments: a maintainer closes the issue once any real secret is rotated.
    assert "gh issue close" not in issue
    assert re.search(r'elif \[ -n "\$number" \]; then\n\s+gh issue comment ', issue)


def test_secret_scans_pin_their_actions_by_commit() -> None:
    for name in ("gitleaks.yml", "secret-scan-nightly.yml"):
        for ref in re.findall(r"uses: (\S+)", (WORKFLOWS / name).read_text()):
            assert re.fullmatch(r"[\w.-]+/[\w.-]+@[0-9a-f]{40}", ref), f"{name}: {ref} isn't pinned to a commit"
