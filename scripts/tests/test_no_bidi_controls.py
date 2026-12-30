# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
# SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
#
"""
No tracked text file carries a bidirectional control character (Trojan Source, CVE-2021-42574).

A bidi control makes an editor or a review diff show a line in another order than the one a compiler or interpreter
reads, so code can look like it does one thing and do another; GitHub flags such files. They also get in by accident,
where a tool turns a typed `\\u` escape into the character itself. Code that needs these characters builds them with
`chr()` or writes escapes.

The check reads every file `git ls-files` lists, skipping binaries (a NUL byte, or not UTF-8) and test fixtures (a
`fixtures/` directory: committed sample files, not source). It runs on the host (`make test-scripts`) and in CI's
`Scripts Tests`.

Run with: `python -m pytest scripts/tests/test_no_bidi_controls.py -v`.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

# The embeddings and overrides (U+202A-U+202E), the isolates (U+2066-U+2069), the directional marks (U+200E, U+200F)
# and the Arabic letter mark (U+061C). Written as numbers, so this file holds none of them.
BIDI_CONTROLS = frozenset({*range(0x202A, 0x202F), *range(0x2066, 0x206A), 0x200E, 0x200F, 0x061C})


def _tracked_text_files() -> list[tuple[str, str]]:
    """(path, text) for each tracked file that is UTF-8 text outside a fixtures directory."""
    listing = subprocess.run(  # noqa: S603 - fixed argv
        ["git", "-C", str(REPO_ROOT), "ls-files", "-z"],  # noqa: S607 - git on the host's PATH
        capture_output=True,
        check=True,
    ).stdout.decode()
    files = []
    for name in filter(None, listing.split("\0")):
        path = REPO_ROOT / name
        if "fixtures" in Path(name).parts or not path.is_file():
            continue
        data = path.read_bytes()
        if b"\0" in data:
            continue
        try:
            files.append((name, data.decode("utf-8")))
        except UnicodeDecodeError:
            continue
    return files


def bidi_controls_in(files: list[tuple[str, str]]) -> list[str]:
    """`path:line: U+XXXX` for every bidi control character in the given files."""
    return [
        f"{name}:{number}: U+{ord(char):04X}"
        for name, text in files
        for number, line in enumerate(text.splitlines(), 1)
        for char in line
        if ord(char) in BIDI_CONTROLS
    ]


def test_the_listing_reads_the_repository() -> None:
    """The guard must look at real source, or an empty listing would pass it."""
    names = {name for name, _ in _tracked_text_files()}
    assert {"engine/packages/library-api/src/download-names.ts", "Makefile", "scripts/tests/test_no_bidi_controls.py"} <= names
    assert not any("fixtures" in Path(name).parts for name in names)


def test_no_tracked_text_file_has_a_bidi_control() -> None:
    assert bidi_controls_in(_tracked_text_files()) == []


def test_the_check_finds_one() -> None:
    """A line holding a right-to-left override, built here with chr() so this file stays clean."""
    sample = f"ok\naccess = 'user{chr(0x202E)} ;admin'\n"
    assert bidi_controls_in([("sample.py", sample)]) == ["sample.py:2: U+202E"]
