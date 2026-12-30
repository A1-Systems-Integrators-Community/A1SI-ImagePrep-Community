# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
"""
The Windows mirror's scripts (docs/reference/windows-mirror.md).

Windows PowerShell 5.1 reads a BOM-less file as the ANSI code page, so the scripts stay plain ASCII; and the Windows
driver must not drift from the Makefile: every Makefile target is either a target there or listed below as not run on
Windows.

Run with: `python -m pytest scripts/tests/test_windows_scripts.py -v`.
"""

from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
WINDOWS = REPO_ROOT / "scripts" / "windows"


# Targets that make no sense on Windows: bash and openssl-free tooling run in WSL.
NOT_ON_WINDOWS = {
    "test-scripts",  # drives make and bash
    "help",
}


def test_windows_scripts_are_plain_ascii() -> None:
    files = [*WINDOWS.glob("*.ps1"), *WINDOWS.glob("*.cmd")]
    assert files
    for f in files:
        f.read_bytes().decode("ascii")


def test_every_makefile_target_has_a_windows_target_or_a_reason() -> None:
    targets = set(re.findall(r"^([a-z][a-z0-9-]*):", (REPO_ROOT / "Makefile").read_text(), flags=re.M))
    driver = (WINDOWS / "imageprep.ps1").read_text()
    on_windows = set(re.findall(r"^function T-([a-z0-9-]+)", driver, flags=re.M))
    missing = targets - on_windows - NOT_ON_WINDOWS
    assert not missing, f"Makefile targets with no Windows counterpart in imageprep.ps1: {sorted(missing)}"
