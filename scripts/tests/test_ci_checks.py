# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
"""
The required checks and the secret scans, read from .github/ (no GitHub API).

- Every required check runs on every pull request into main, whatever it changes, and every push to main keeps its run.
- Every action is pinned to a commit, no job has more than a reading token, and each one has a time limit.
- The rulesets are ones a single maintainer can work under.
- Secret Detection scans only the commits a branch brings; the all-branches scan covers every branch, blocks
  nothing, says nowhere where a finding is, and splits its privileges: the job running gitleaks reads, the job filing
  the issue writes issues only. Both read merge commits with --remerge-diff.

Run with: `python -m pytest scripts/tests/test_ci_checks.py -v`.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = REPO_ROOT / ".github" / "workflows"
RULESETS = REPO_ROOT / ".github" / "rulesets"
RULESET = RULESETS / "required-checks.json"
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
    text = (WORKFLOWS / "secret-scan.yml").read_text()
    assert '--log-opts="--full-history --remerge-diff --all"' in text
    assert re.search(r"^  workflow_dispatch:", text, re.MULTILINE)
    assert re.search(r"^permissions: \{\}$", text, re.MULTILINE), "no workflow-wide token rights"
    jobs = text.split("\njobs:\n", 1)[1]
    scan, issue = re.split(r"^  issue:\n", jobs, maxsplit=1, flags=re.MULTILINE)
    assert re.search(r"permissions:\n\s+contents: read\n\s+outputs:", scan), "the gitleaks job may only read"
    assert re.search(r"permissions:\n\s+issues: write\n\s+steps:", issue), "the issue job may only write issues"
    assert "uses:" not in issue, "the issue job runs only GitHub's gh CLI"
    # A clean run only comments: a maintainer closes the issue once any real secret is rotated.
    assert "gh issue close" not in issue
    assert re.search(r'elif \[ -n "\$number" \]; then\n\s+gh issue comment ', issue)


def test_all_branches_scan_never_says_where_a_finding_is() -> None:
    """The issue, the log and the summary are public: a place in them points at a secret nobody has rotated yet."""
    text = (WORKFLOWS / "secret-scan.yml").read_text()
    scan = text[text.index("- name: Scan every branch") : text.index("\n  issue:\n")]
    assert "--verbose" not in scan and "GITHUB_STEP_SUMMARY" not in text and "upload-artifact" not in text
    (outputs,) = re.findall(r"^    outputs:\n((?:      .+\n)+)", text, re.MULTILINE)
    assert outputs == "      findings: ${{ steps.scan.outputs.findings }}\n", "only the number leaves the job"
    assert re.findall(r"jq (.+?) \"\$report\"", scan) == ["length"]


def test_every_action_is_pinned_by_commit() -> None:
    """A tag can be moved to other code; a commit cannot. The comment is what Dependabot reads and updates."""
    for path in WORKFLOWS.glob("*.yml"):
        for line in re.findall(r"uses: (.+)", path.read_text()):
            assert re.fullmatch(r"[\w.-]+/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+", line), f"{path.name}: {line}"


def test_an_action_has_one_version_everywhere() -> None:
    versions: dict[str, set[str]] = {}
    for path in WORKFLOWS.glob("*.yml"):
        for action, ref in re.findall(r"uses: (\S+?)@(.+)", path.read_text()):
            versions.setdefault(action, set()).add(ref)
    assert {a: v for a, v in versions.items() if len(v) > 1} == {}


def test_jobs_get_a_reading_token_a_time_limit_and_leave_no_token_on_disk() -> None:
    for path in WORKFLOWS.glob("*.yml"):
        text = path.read_text()
        assert re.search(r"^permissions:(\n  contents: read| \{\})$", text, re.MULTILINE), path.name
        writes = re.findall(r"^ +([\w-]+): write", text, re.MULTILINE)
        assert writes == (["issues"] if path.name == "secret-scan.yml" else []), path.name
        jobs = re.split(r"^  [\w-]+:\n", text.split("\njobs:\n", 1)[1], flags=re.MULTILINE)
        assert all("timeout-minutes:" in job for job in jobs if job.strip().startswith("name:")), path.name
        assert text.count("uses: actions/checkout@") == text.count("persist-credentials: false"), path.name


def test_no_install_script_runs_in_the_engine() -> None:
    """onnxruntime-node's downloads GPU libraries on Linux x64 with no checksum; the engine never loads them."""
    for path in WORKFLOWS.glob("*.yml"):
        text = path.read_text()
        for job in re.split(r"^  [\w-]+:\n", text.split("\njobs:\n", 1)[1], flags=re.MULTILINE):
            in_engine = re.search(r"defaults:\n\s+run:\n\s+working-directory: engine\n", job)
            for step in re.split(r"^      - ", job, flags=re.MULTILINE):
                if "npm --prefix engine ci" in step or (
                    "npm ci" in step and ("working-directory: engine" in step or (in_engine and "working-directory:" not in step))
                ):
                    assert " ci --ignore-scripts " in step, f"{path.name}: {step}"
    makefile = (REPO_ROOT / "Makefile").read_text()
    assert re.findall(r"\$\(ENGINE_NPM\) ci (\S+)", makefile) == ["--ignore-scripts"]


def test_the_model_runtime_reports_nothing_from_a_workflow() -> None:
    """Whatever builds the upscale model, starts the engine or tests it can load ONNX Runtime."""
    runs = {p.name for p in WORKFLOWS.glob("*.yml") if re.search(r"upscale-model\.mjs|sidecar", p.read_text())}
    assert runs == {"ci-backend.yml", "ci-build.yml", "ci-engine.yml", "ci-package.yml"}
    for name in runs:
        assert re.search(r'^env:\n  ORT_DISABLE_TELEMETRY: "1"$', (WORKFLOWS / name).read_text(), re.MULTILINE), name


def test_a_run_on_main_is_never_canceled() -> None:
    """The badges and the history of main read those runs. Only pull requests share a group; every other run has its own."""
    for path in WORKFLOWS.glob("*.yml"):
        text = path.read_text()
        if re.search(r"^  push:", text, re.MULTILINE):
            group = "${{ github.event.pull_request.number || github.run_id }}"
            assert f"\n  group: {path.stem}-{group}\n" in text, path.name


def test_the_rulesets_fit_one_maintainer_and_keep_the_sign_off() -> None:
    main = json.loads((RULESETS / "main-branch.json").read_text())
    rules = {r["type"]: r.get("parameters", {}) for r in main["rules"]}
    assert set(rules) == {"deletion", "non_fast_forward", "pull_request"}
    # Nobody can approve their own pull request; with a second maintainer both of these change.
    assert rules["pull_request"]["required_approving_review_count"] == 0
    assert rules["pull_request"]["require_code_owner_review"] is False
    # A merge commit keeps each commit as its author signed it; squash and rebase write new ones.
    assert rules["pull_request"]["allowed_merge_methods"] == ["merge"]
    tags = json.loads((RULESETS / "release-tags.json").read_text())
    assert (tags["target"], {r["type"] for r in tags["rules"]}) == ("tag", {"deletion", "non_fast_forward", "update"})
    for path in RULESETS.glob("*.json"):
        ruleset = json.loads(path.read_text())
        assert (ruleset["enforcement"], ruleset["bypass_actors"]) == ("active", []), path.name


def test_every_code_owner_pattern_has_an_owner_and_a_file() -> None:
    lines = [n for n in (REPO_ROOT / ".github" / "CODEOWNERS").read_text().splitlines() if n and n[0] != "#"]
    for line in lines:
        pattern, *owners = line.split()
        assert owners and all(re.fullmatch(r"@[\w-]+(/[\w-]+)?", o) for o in owners), line
        assert pattern == "*" or (REPO_ROOT / pattern.strip("/")).exists(), f"{pattern} is not in the repository"
