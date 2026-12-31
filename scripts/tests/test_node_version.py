# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
"""
One Node for the whole project: the exact version in .node-version.

Development, every GitHub job, the engine that ships and the types the code is checked against take that one version.
`node scripts/fetch-node.mjs --update <version>` moves all of them; these tests fail when something is left behind or a new
place names a version of its own.

Run with: `python -m pytest scripts/tests/test_node_version.py -v`.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = sorted((REPO_ROOT / ".github" / "workflows").glob("*.yml"))
NPM_TREES = ("desktop", "e2e", "engine", "frontend")
VERSION = (REPO_ROOT / ".node-version").read_text().strip()
MAJOR = VERSION.split(".")[0]
# Other projects' texts, and what was true of an earlier release
NOT_NOW = (":!engine/notices", ":!CHANGELOG.md")


def _files(*patterns: str) -> list[Path]:
    """The repository's files, those not committed yet included."""
    listed = subprocess.run(  # noqa: S603 - fixed argv
        ["git", "-C", str(REPO_ROOT), "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", *patterns],  # noqa: S607
        capture_output=True,
        text=True,
        check=True,
    )
    return [REPO_ROOT / name for name in listed.stdout.split("\0") if name and (REPO_ROOT / name).is_file()]


def _name(path: Path) -> str:
    return path.relative_to(REPO_ROOT).as_posix()


def _jobs(text: str) -> list[str]:
    """Each job of a workflow, without the lines that are only a comment."""
    jobs = re.split(r"^  [\w-]+:\n", text.split("\njobs:\n", 1)[1], flags=re.MULTILINE)[1:]
    return ["\n".join(line for line in job.splitlines() if not line.lstrip().startswith("#")) for job in jobs]


def test_the_version_is_exact_and_said_in_one_file() -> None:
    assert re.fullmatch(r"24\.\d+\.\d+", VERSION), "an exact Node 24 LTS release"
    assert [_name(p) for p in _files("*.node-version", "*.nvmrc", "*.tool-versions")] == [".node-version"]
    assert json.loads((REPO_ROOT / "engine" / "node.lock.json").read_text())["version"] == VERSION


@pytest.mark.parametrize("tree", NPM_TREES)
def test_npm_refuses_any_other_node(tree: str) -> None:
    manifest = json.loads((REPO_ROOT / tree / "package.json").read_text())
    assert manifest["devEngines"]["runtime"] == {"name": "node", "version": VERSION, "onFail": "error"}


def test_no_package_accepts_a_range() -> None:
    """`engines` would be a second answer to the same question."""
    manifests = _files("*package.json")
    assert len(manifests) > len(NPM_TREES)
    assert [_name(p) for p in manifests if "engines" in json.loads(p.read_text())] == []


@pytest.mark.parametrize("tree", NPM_TREES)
def test_the_types_are_those_of_this_node(tree: str) -> None:
    manifest = json.loads((REPO_ROOT / tree / "package.json").read_text())
    lock = json.loads((REPO_ROOT / tree / "package-lock.json").read_text())
    assert re.fullmatch(rf"\^{MAJOR}\.\d+\.\d+", manifest["devDependencies"]["@types/node"])
    assert lock["packages"]["node_modules/@types/node"]["version"].split(".")[0] == MAJOR


def test_dependabot_leaves_the_types_on_this_major() -> None:
    config = (REPO_ROOT / ".github" / "dependabot.yml").read_text()
    held = {
        re.search(r"directory: /(\S*)", entry)[1]
        for entry in re.split(r"^  - package-ecosystem: ", config, flags=re.MULTILINE)
        if re.search(r'dependency-name: "@types/node"\n\s+update-types: \[version-update:semver-major\]', entry)
    }
    assert held == set(NPM_TREES)


def test_every_job_that_runs_node_sets_up_this_one() -> None:
    """A runner has a Node of its own, so a job that forgets the step passes, on whatever version that is."""
    runs_node = re.compile(r"(?:^|[\s$(;&|])(?:node|npm|npx) |scripts/tests/ ")
    seen = 0
    for path in WORKFLOWS:
        for job in _jobs(path.read_text()):
            given = re.findall(r"uses: actions/setup-node@.+\n\s+with:\n\s+(.+)", job)
            assert set(given) <= {"node-version-file: .node-version"}, f"{path.name}: {given}"
            assert "node-version:" not in job, path.name
            first = runs_node.search(job)
            if first:
                assert given, f"{path.name}: a job runs Node and does not set it up"
                assert job.index("actions/setup-node@") < first.start(), f"{path.name}: Node runs before it is set up"
                seen += 1
    assert seen == 13, "the search finds the jobs that run Node (a new one: count it here)"


def _plan(target: str) -> str:
    """What make would run for a target, its variables filled in."""
    env = {k: v for k, v in os.environ.items() if k not in {"MAKEFLAGS", "MAKELEVEL", "MFLAGS"}}
    done = subprocess.run(  # noqa: S603 - fixed argv
        ["make", "-n", "--no-print-directory", target],  # noqa: S607
        cwd=REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=True,
    )
    return done.stdout


def test_every_make_target_runs_on_this_node() -> None:
    """macOS's make 3.81 ignores an exported PATH for a simple command, so each command names the project's Node."""
    fetch = _plan("node")
    bin_dir = re.escape(f"{REPO_ROOT}/.dev/node/bin")
    ours = re.compile(rf'env PATH="{bin_dir}:\$PATH" (?:node|npm|npx) ')
    bare = re.compile(r"(?:^|[\s;&|(])(?:node|npm|npx) ", re.MULTILINE)
    targets = set(re.findall(r"^([a-z][\w-]*):", (REPO_ROOT / "Makefile").read_text(), flags=re.MULTILINE))
    assert len(targets) > 35
    for target in sorted(targets - {"node", "help", "desktop-token"}):
        plan = _plan(target)
        assert plan.count(fetch) == 1, f"make {target} does not fetch the project's Node first"
        other = bare.search(ours.sub("", plan.replace(fetch, "")))
        assert not other, f"make {target} takes the Node of the PATH: {other}"


def test_every_bundle_is_built_for_this_node() -> None:
    targets = [
        (_name(path), target)
        for path in _files("*.ts", "*.mjs", "*.js", "*.cjs")
        for target in re.findall(r"target: '(node[\d.]*)'", path.read_text())
    ]
    assert len(targets) > 10
    assert [t for t in targets if t[1] != f"node{MAJOR}"] == []


def test_nothing_names_another_node() -> None:
    names = re.compile(r"\bNode(?:\.js)?[ @]v?(\d+)")
    kinds = ("*.md", "*.yml", "*.ps1", "*.cmd", "*.sh", "*.py", "Makefile", "*.mjs", "*.cjs", "*.js", "*.ts")
    other = [
        f"{_name(path)}: {found[0]}"
        for path in _files(*kinds, *NOT_NOW)
        for found in names.finditer(path.read_text())
        if found[1] != MAJOR
    ]
    assert other == []


def test_the_documents_tell_a_reader_to_install_this_one() -> None:
    said = {
        _name(path): set(re.findall(r"\bNode (\d+\.\d+\.\d+)", path.read_text())) for path in _files("*.md", *NOT_NOW)
    }
    assert {name for name, versions in said.items() if versions} >= {"README.md", "CONTRIBUTING.md", "docs/reference/operations.md"}
    assert {name: versions for name, versions in said.items() if versions - {VERSION}} == {}
