# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
"""
The Makefile's desktop targets.

`make desktop-token` writes the dev launch token the shell reads (desktop/src/dev/dev-config.ts): 32 random bytes in
base64url, in a file only its owner can read, kept between launches, never printed and never committed.

Run with: `python -m pytest scripts/tests/test_desktop_make.py -v`.
"""

from __future__ import annotations

import re
import stat
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def _make(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(  # noqa: S603 - fixed argv; args are this module's literals and a tmp path
        ["make", "--no-print-directory", "-C", str(REPO_ROOT), *args],  # noqa: S607 - make on the host's PATH
        capture_output=True,
        text=True,
        check=True,
    )


def test_the_token_is_private_well_formed_and_kept(tmp_path: Path) -> None:
    token_file = tmp_path / "dev" / "launch-token"
    first = _make("desktop-token", f"DESKTOP_TOKEN_FILE={token_file}")
    token = token_file.read_text()
    assert re.fullmatch(r"[A-Za-z0-9_-]{43}", token)
    assert stat.S_IMODE(token_file.stat().st_mode) == 0o600
    assert token not in first.stdout + first.stderr

    token_file.chmod(0o644)
    _make("desktop-token", f"DESKTOP_TOKEN_FILE={token_file}")
    assert token_file.read_text() == token
    assert stat.S_IMODE(token_file.stat().st_mode) == 0o600


def test_the_token_file_is_ignored_by_git() -> None:
    ignored = subprocess.run(  # noqa: S603 - fixed argv
        ["git", "-C", str(REPO_ROOT), "check-ignore", "-q", ".dev/launch-token"],  # noqa: S607 - git on the PATH
        check=False,
    )
    assert ignored.returncode == 0
