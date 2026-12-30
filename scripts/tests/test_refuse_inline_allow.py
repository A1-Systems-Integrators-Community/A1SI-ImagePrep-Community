# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
"""
A pull request may not add gitleaks' inline allow marker (scripts/ci/refuse-inline-allow.sh): exercised against throwaway
git repositories, a merge resolution included.

Run with: `python -m pytest scripts/tests/test_refuse_inline_allow.py -v`.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

REFUSE_INLINE_ALLOW = Path(__file__).resolve().parents[1] / "ci" / "refuse-inline-allow.sh"
# Built in two parts, so this file doesn't carry the marker refuse-inline-allow.sh looks for.
MARKER = "gitleaks:" + "allow"


class TestRefuseInlineAllow:
    """scripts/ci/refuse-inline-allow.sh against throwaway repositories: a `main` and a PR branch on top of it."""

    SECRET_LINE = f'token = "not-a-real-token-but-shaped-like-one"  # {MARKER}\n'

    @pytest.fixture()
    def repo(self, tmp_path: Path):
        env = {
            "PATH": os.environ["PATH"],
            "HOME": str(tmp_path),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_AUTHOR_NAME": "t",
            "GIT_AUTHOR_EMAIL": "t@example.invalid",
            "GIT_COMMITTER_NAME": "t",
            "GIT_COMMITTER_EMAIL": "t@example.invalid",
        }

        def git(*args: str, check: bool = True) -> str:
            result = subprocess.run(  # noqa: S603 - fixed argv; args are this test's literals
                ["git", *args],  # noqa: S607 - git on the PATH
                cwd=tmp_path,
                env=env,
                capture_output=True,
                text=True,
                check=check,
            )
            return result.stdout.strip()

        def commit(name: str, text: str, message: str) -> None:
            (tmp_path / name).write_text(text)
            git("add", name)
            git("commit", "-q", "-m", message)

        def refuse(range_: str) -> subprocess.CompletedProcess:
            return subprocess.run(  # noqa: S603 - fixed argv: this repo's script and a range
                ["bash", str(REFUSE_INLINE_ALLOW), range_],  # noqa: S607 - bash on the PATH
                cwd=tmp_path,
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )

        git("init", "-q", "-b", "main")
        commit("app.py", "value = 1\n", "base")
        git("switch", "-q", "-c", "pr")
        return git, commit, refuse

    def test_a_clean_range_passes(self, repo) -> None:
        git, commit, refuse = repo
        commit("app.py", "value = 2\n", "change")
        assert refuse("main..pr").returncode == 0

    def test_an_added_marker_fails_and_the_line_is_never_printed(self, repo) -> None:
        git, commit, refuse = repo
        commit("config.py", self.SECRET_LINE, "add a suppressed secret")
        result = refuse("main..pr")
        assert result.returncode == 1
        assert result.stdout.strip() == f"{git('rev-parse', '--short=12', 'HEAD')} config.py"
        assert "not-a-real-token" not in result.stdout + result.stderr

    def test_a_marker_added_while_resolving_a_merge_fails(self, repo) -> None:
        git, commit, refuse = repo
        commit("app.py", "value = 2\n", "pr side")
        git("switch", "-q", "main")
        commit("app.py", "value = 3\n", "main side")
        git("switch", "-q", "pr")
        git("merge", "-q", "main", check=False)  # conflicts on app.py: the resolution is the merge commit's own change
        (Path(git("rev-parse", "--show-toplevel")) / "app.py").write_text("value = 4\n" + self.SECRET_LINE)
        git("add", "app.py")
        git("commit", "-q", "--no-edit")
        result = refuse("main..pr")
        assert result.returncode == 1
        assert result.stdout.strip() == f"{git('rev-parse', '--short=12', 'HEAD')} app.py"

    def test_a_marker_already_on_main_is_not_the_prs(self, repo) -> None:
        git, commit, refuse = repo
        git("switch", "-q", "main")
        commit("legacy.py", self.SECRET_LINE, "older marker")
        git("switch", "-q", "pr")
        git("merge", "-q", "--no-edit", "main")
        commit("app.py", "value = 5\n", "pr change")
        assert refuse("main..pr").returncode == 0
